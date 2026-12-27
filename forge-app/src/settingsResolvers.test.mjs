import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import resolverModule from '@forge/resolver';
import { createApiKeyStore } from './apiKeyStore.js';
import {
  ADMIN_REQUIRED_MESSAGE,
  INSTANCE_URL_KEY,
  defineSettingsResolvers,
  hasJiraAdminPermission,
} from './settingsResolvers.js';

const Resolver = resolverModule.default ?? resolverModule;

// Definitions any user of the issue panel may call.
const OPEN_TO_ALL_USERS = ['getSettings'];

function fakeKvs(entries = {}, secrets = {}) {
  const values = new Map(Object.entries(entries));
  const secretValues = new Map(Object.entries(secrets));
  const writes = [];
  return {
    values,
    secretValues,
    writes,
    get: async (key) => values.get(key),
    set: async (key, value) => {
      writes.push(['set', key]);
      values.set(key, value);
    },
    delete: async (key) => {
      writes.push(['delete', key]);
      values.delete(key);
    },
    getSecret: async (key) => secretValues.get(key),
    setSecret: async (key, value) => {
      writes.push(['setSecret', key]);
      secretValues.set(key, value);
    },
    deleteSecret: async (key) => {
      writes.push(['deleteSecret', key]);
      secretValues.delete(key);
    },
  };
}

// A resolver with the settings definitions, a saved connection and a recording
// fetch, called the way Forge calls it.
function setup({ isJiraAdmin }) {
  const kvs = fakeKvs(
    { [INSTANCE_URL_KEY]: 'https://acme.testplanit.com' },
    { testplanit_api_key: 'tpi_saved' }
  );
  const apiKeyStore = createApiKeyStore(kvs);
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    return { ok: true, status: 200, json: async () => ({ version: '1.3.1' }) };
  };

  const resolver = new Resolver();
  defineSettingsResolvers(resolver, {
    kvs,
    apiKeyStore,
    getConnection: async () => ({
      instanceUrl: (await kvs.get(INSTANCE_URL_KEY)) || null,
      apiKey: await apiKeyStore.read(),
    }),
    fetch,
    isJiraAdmin,
  });

  const handler = resolver.getDefinitions();
  return {
    kvs,
    requests,
    definitionKeys: Object.keys(resolver.functions),
    invoke: (functionKey, payload) =>
      handler({ call: { functionKey, payload }, context: {} }),
  };
}

const jiraResponse = (body, ok = true) => ({ ok, json: async () => body });

describe('hasJiraAdminPermission', () => {
  it('is true when Jira reports the Administer permission', async () => {
    const isAdmin = await hasJiraAdminPermission(async () =>
      jiraResponse({ permissions: { ADMINISTER: { havePermission: true } } })
    );
    assert.equal(isAdmin, true);
  });

  it('is false when Jira reports the permission as missing', async () => {
    const isAdmin = await hasJiraAdminPermission(async () =>
      jiraResponse({ permissions: { ADMINISTER: { havePermission: false } } })
    );
    assert.equal(isAdmin, false);
  });

  it('is false when the request fails or the answer has another shape', async () => {
    const answers = [
      jiraResponse({ permissions: { ADMINISTER: { havePermission: true } } }, false),
      jiraResponse({}),
      jiraResponse({ permissions: {} }),
      jiraResponse({ permissions: { ADMINISTER: { havePermission: 'true' } } }),
    ];
    for (const answer of answers) {
      assert.equal(await hasJiraAdminPermission(async () => answer), false);
    }
  });

  it('passes on an error from the request', async () => {
    const needsConsent = new Error('Authentication Required');
    await assert.rejects(
      hasJiraAdminPermission(async () => {
        throw needsConsent;
      }),
      needsConsent
    );
  });
});

describe('settings resolvers called by a user who is not a Jira administrator', () => {
  const payload = { instanceUrl: 'https://other.testplanit.com', apiKey: '' };

  it('refuses every definition except the ones open to all users', async () => {
    const { definitionKeys, invoke, kvs, requests } = setup({
      isJiraAdmin: async () => false,
    });
    const restricted = definitionKeys.filter(
      (key) => !OPEN_TO_ALL_USERS.includes(key)
    );
    assert.deepEqual(restricted.sort(), [
      'clearSettings',
      'saveSettings',
      'testConnection',
    ]);

    for (const key of restricted) {
      const result = await invoke(key, payload);
      assert.equal(result.success, false, key);
      assert.equal(result.error ?? result.message, ADMIN_REQUIRED_MESSAGE, key);
    }

    assert.deepEqual(kvs.writes, []);
    assert.deepEqual(requests, []);
    assert.equal(kvs.values.get(INSTANCE_URL_KEY), 'https://acme.testplanit.com');
    assert.equal(kvs.secretValues.get('testplanit_api_key'), 'tpi_saved');
  });

  it('still reports the saved connection without the key', async () => {
    const { invoke } = setup({ isJiraAdmin: async () => false });
    assert.deepEqual(await invoke('getSettings'), {
      instanceUrl: 'https://acme.testplanit.com',
      hasApiKey: true,
    });
  });

  it('does not answer when the administrator check itself fails', async () => {
    const needsConsent = new Error('Authentication Required');
    const { definitionKeys, invoke, kvs, requests } = setup({
      isJiraAdmin: async () => {
        throw needsConsent;
      },
    });

    for (const key of definitionKeys) {
      if (OPEN_TO_ALL_USERS.includes(key)) continue;
      await assert.rejects(invoke(key, payload), needsConsent, key);
    }
    assert.deepEqual(kvs.writes, []);
    assert.deepEqual(requests, []);
  });
});

describe('settings resolvers called by a Jira administrator', () => {
  const asAdmin = { isJiraAdmin: async () => true };

  it('saves a new URL and key', async () => {
    const { invoke, kvs } = setup(asAdmin);
    const result = await invoke('saveSettings', {
      instanceUrl: 'https://other.testplanit.com/',
      apiKey: ' tpi_new ',
    });

    assert.deepEqual(result, { success: true });
    assert.equal(kvs.values.get(INSTANCE_URL_KEY), 'https://other.testplanit.com');
    assert.equal(kvs.secretValues.get('testplanit_api_key'), 'tpi_new');
  });

  it('keeps the saved key when the key field is blank', async () => {
    const { invoke, kvs } = setup(asAdmin);
    await invoke('saveSettings', {
      instanceUrl: 'https://other.testplanit.com',
      apiKey: '',
    });

    assert.equal(kvs.secretValues.get('testplanit_api_key'), 'tpi_saved');
  });

  it('tests the saved key against the given URL when the key field is blank', async () => {
    const { invoke, requests } = setup(asAdmin);
    const result = await invoke('testConnection', {
      instanceUrl: 'https://acme.testplanit.com/',
      apiKey: '',
    });

    assert.equal(result.success, true);
    assert.deepEqual(
      requests.map((request) => [request.url, request.headers['X-Forge-Api-Key']]),
      [
        ['https://acme.testplanit.com/version.json', undefined],
        [
          'https://acme.testplanit.com/api/integrations/jira/test-connection',
          'tpi_saved',
        ],
      ]
    );
  });

  it('clears the saved URL and key', async () => {
    const { invoke, kvs } = setup(asAdmin);

    assert.deepEqual(await invoke('clearSettings'), { success: true });
    assert.equal(kvs.values.has(INSTANCE_URL_KEY), false);
    assert.equal(kvs.secretValues.has('testplanit_api_key'), false);
  });
});
