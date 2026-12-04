import type { Deployment, Environment } from "@/lib/config";

export type DeploymentInfo = {
  environment: Environment;
  commit: {
    sha: string;
    shortSha: string;
    message: string | null;
    url: string | null;
  } | null;
  branch: { name: string; url: string | null } | null;
  url: string | null;
  productionUrl: string | null;
};

/** Web URL of the repository, when it is hosted on GitHub. */
function githubRepoUrl(deployment: Deployment): string | null {
  const { gitProvider, repoOwner, repoSlug } = deployment;
  if (gitProvider !== "github" || !repoOwner || !repoSlug) return null;
  return `https://github.com/${repoOwner}/${repoSlug}`;
}

function https(host: string | null): string | null {
  return host ? `https://${host}` : null;
}

/** Shapes raw deployment config into what the settings page shows, with links. */
export function describeDeployment(
  environment: Environment,
  deployment: Deployment,
): DeploymentInfo {
  const repoUrl = githubRepoUrl(deployment);
  const { commitSha, branch } = deployment;

  return {
    environment,
    commit: commitSha
      ? {
          sha: commitSha,
          shortSha: commitSha.slice(0, 7),
          message: deployment.commitMessage,
          url: repoUrl && `${repoUrl}/commit/${commitSha}`,
        }
      : null,
    branch: branch
      ? {
          name: branch,
          url:
            repoUrl &&
            `${repoUrl}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`,
        }
      : null,
    url: https(deployment.url),
    productionUrl: https(deployment.productionUrl),
  };
}
