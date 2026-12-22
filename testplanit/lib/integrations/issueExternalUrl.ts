import { IntegrationProvider } from "~/zenstack/models";

/**
 * The link to an issue in its tracker, built from the integration's base URL
 * and the issue's key, or null when the key does not fit the provider.
 */
export const constructExternalUrl = (
  provider: IntegrationProvider,
  baseUrl: string | undefined,
  externalKey: string
): string | null => {
  // ClickUp is not self-hosted — task URLs are always app.clickup.com,
  // independent of any configured baseUrl.
  if (provider === IntegrationProvider.CLICKUP) {
    return `https://app.clickup.com/t/${externalKey}`;
  }

  if (!baseUrl) {
    return null;
  }

  // Remove trailing slash from baseUrl
  const cleanBaseUrl = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;

  switch (provider) {
    case IntegrationProvider.JIRA:
      // JIRA: baseUrl/browse/KEY
      return `${cleanBaseUrl}/browse/${externalKey}`;
    case IntegrationProvider.GITHUB:
      // GitHub: baseUrl/issues/NUMBER (externalKey should be just the number)
      return `${cleanBaseUrl}/issues/${externalKey}`;
    case IntegrationProvider.AZURE_DEVOPS:
      // Azure DevOps: baseUrl/_workitems/edit/ID
      return `${cleanBaseUrl}/_workitems/edit/${externalKey}`;
    case IntegrationProvider.GITLAB: {
      // GitLab key format: "namespace/project#iid"
      const match = externalKey.match(/^(.+)#(\d+)$/);
      if (match) return `${cleanBaseUrl}/${match[1]}/-/issues/${match[2]}`;
      return null;
    }
    case IntegrationProvider.GITEA: {
      // Gitea/Forgejo/Gogs key format: "owner/repo#number"
      const match = externalKey.match(/^(.+)#(\d+)$/);
      if (match) return `${cleanBaseUrl}/${match[1]}/issues/${match[2]}`;
      return null;
    }
    case IntegrationProvider.OPENPROJECT:
      // OpenProject key format: "#number", or "PROJ-number" with project-based ids
      return `${cleanBaseUrl}/work_packages/${encodeURIComponent(externalKey.replace(/^#/, ""))}`;
    case IntegrationProvider.REDMINE: {
      // Redmine key format: "#id"
      const match = externalKey.match(/^#?(\d+)$/);
      if (match) return `${cleanBaseUrl}/issues/${match[1]}`;
      return null;
    }
    case IntegrationProvider.MANTISBT: {
      // MantisBT key format: "#id"
      const match = externalKey.match(/^#?(\d+)$/);
      if (match) return `${cleanBaseUrl}/view.php?id=${match[1]}`;
      return null;
    }
    case IntegrationProvider.SIMPLE_URL:
      // For simple URL, use the baseUrl as a template if it contains {issueId}
      if (baseUrl.includes("{issueId}")) {
        return baseUrl.replace("{issueId}", externalKey);
      }
      return `${cleanBaseUrl}/${externalKey}`;
    default:
      return null;
  }
};
