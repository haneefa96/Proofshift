import type { Config } from "./config.ts";
import { git } from "./git.ts";

export interface Issue {
  number: number;
  title: string;
  body: string;
  url: string;
}

interface ApiIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  pull_request?: unknown;
}

/**
 * The only GitHub operations ProofShift can do: read issues, push a branch, open a draft PR.
 * There is deliberately no merge or approve call. Merging is a human decision.
 */
export class GitHub {
  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  private async request<T>(path: string, body?: unknown): Promise<T> {
    const { apiUrl, token } = this.config.github;
    const response = await fetch(`${apiUrl}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "proofshift",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) throw new Error(`GitHub ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return (await response.json()) as T;
  }

  async issue(number: number): Promise<Issue> {
    const item = await this.request<ApiIssue>(`/repos/${this.config.target.issueRepo}/issues/${number}`);
    if (item.pull_request) throw new Error(`#${number} is a pull request, not an issue`);
    return { number: item.number, title: item.title, body: item.body ?? "", url: item.html_url };
  }

  async openIssuesWithLabel(label: string): Promise<number[]> {
    const query = new URLSearchParams({ state: "open", labels: label, sort: "created", direction: "asc", per_page: "50" });
    const items = await this.request<ApiIssue[]>(`/repos/${this.config.target.issueRepo}/issues?${query}`);
    return items.filter((item) => !item.pull_request).map((item) => item.number);
  }

  async pushBranch(dir: string, sha: string, branch: string): Promise<void> {
    // The branch name belongs to this job alone, so replacing an earlier push of it is safe.
    await git(dir, ["push", "--quiet", "--force", this.config.github.pushUrl, `${sha}:refs/heads/${branch}`], this.config.github.token);
  }

  /** Returns the existing open PR for the branch if there is one, so a resumed run never opens a second. */
  async openDraftPr(branch: string, title: string, body: string): Promise<string> {
    const { repo, baseBranch } = this.config.target;
    const query = new URLSearchParams({ state: "open", head: `${repo.split("/")[0]}:${branch}` });
    const [existing] = await this.request<{ html_url: string }[]>(`/repos/${repo}/pulls?${query}`);
    if (existing) return existing.html_url;
    const created = await this.request<{ html_url: string }>(`/repos/${repo}/pulls`, { title, body, head: branch, base: baseBranch, draft: true });
    return created.html_url;
  }
}
