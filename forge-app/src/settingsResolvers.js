import {
  apiKeyToTest,
  publicSettings,
  typedApiKey,
} from './connectionSettings.js';

export const INSTANCE_URL_KEY = 'testplanit_instance_url';

export const ADMIN_REQUIRED_MESSAGE =
  'Only Jira administrators can change the TestPlanIt connection.';

// True when Jira reports that the calling user holds the global "Administer
// Jira" permission. `requestMyPermissions` asks Jira as that user.
export async function hasJiraAdminPermission(requestMyPermissions) {
  const response = await requestMyPermissions();
  if (!response.ok) {
    return false;
  }
  const data = await response.json();
  return data?.permissions?.ADMINISTER?.havePermission === true;
}

// The connection settings definitions. The issue panel and the admin page share
// one resolver, so each definition that changes the connection or uses the
// saved key asks `isJiraAdmin` about the caller first. That check runs outside
// the try blocks: a caller who has not yet allowed the app to act for them makes
// it throw, and Jira shows its consent prompt only when the error is not caught.
export function defineSettingsResolvers(
  resolver,
  { kvs, apiKeyStore, getConnection, fetch, isJiraAdmin }
) {
  resolver.define('getSettings', async () => {
    try {
      return publicSettings(await getConnection());
    } catch (error) {
      return { error: error.message };
    }
  });

  resolver.define('saveSettings', async ({ payload }) => {
    if (!(await isJiraAdmin())) {
      return { success: false, error: ADMIN_REQUIRED_MESSAGE };
    }

    try {
      const { instanceUrl } = payload;
      // A blank key field means "keep the saved key"; the form no longer has
      // the saved key to send back.
      const apiKey = typedApiKey(payload.apiKey);

      if (!instanceUrl) {
        return { success: false, error: 'Instance URL is required' };
      }

      try {
        new URL(instanceUrl);
      } catch (err) {
        return { success: false, error: 'Invalid URL format' };
      }

      const cleanUrl = instanceUrl.replace(/\/$/, '');

      await kvs.set(INSTANCE_URL_KEY, cleanUrl);

      if (apiKey) {
        await apiKeyStore.save(apiKey);
      }

      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  resolver.define('testConnection', async ({ payload }) => {
    if (!(await isJiraAdmin())) {
      return { success: false, message: ADMIN_REQUIRED_MESSAGE };
    }

    try {
      const { instanceUrl } = payload;
      const apiKey = apiKeyToTest(payload.apiKey, await apiKeyStore.read());

      if (!instanceUrl) {
        return { success: false, message: 'Instance URL is required' };
      }

      if (!apiKey) {
        return { success: false, message: 'API Key is required' };
      }

      const cleanUrl = instanceUrl.replace(/\/+$/, '');

      // First check the instance is reachable
      const versionUrl = `${cleanUrl}/version.json`;
      const versionResponse = await fetch(versionUrl, {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });

      if (!versionResponse.ok) {
        return {
          success: false,
          message: `Could not reach TestPlanIt instance (status ${versionResponse.status}). Please check the URL.`
        };
      }

      const versionData = await versionResponse.json();

      // Validate the API key using the test-connection endpoint
      const testUrl = `${cleanUrl}/api/integrations/jira/test-connection`;
      const testResponse = await fetch(testUrl, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'X-Forge-Api-Key': apiKey
        }
      });

      if (testResponse.status === 401 || testResponse.status === 403) {
        return {
          success: false,
          message: 'Instance is reachable but the API key is invalid or expired. Please check your key in Admin > Integrations > Jira.'
        };
      }

      if (!testResponse.ok) {
        return {
          success: false,
          message: `Connection test returned status ${testResponse.status}. Please ensure your TestPlanIt instance is v0.15.4 or later.`
        };
      }

      return {
        success: true,
        message: `Successfully connected to TestPlanIt ${versionData.version || 'instance'} — API key is valid.`
      };
    } catch (error) {
      return {
        success: false,
        message: `Connection failed: ${error.message}`
      };
    }
  });

  resolver.define('clearSettings', async () => {
    if (!(await isJiraAdmin())) {
      return { success: false, error: ADMIN_REQUIRED_MESSAGE };
    }

    try {
      await kvs.delete(INSTANCE_URL_KEY);
      await apiKeyStore.clear();
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}
