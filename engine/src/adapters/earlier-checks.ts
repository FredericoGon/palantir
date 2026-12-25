import type { CheckName } from "../core/github-checks.ts";
import { graphql } from "./review-reader.ts";

const EARLIER_CHECKS_QUERY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 50) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    checkSuite {
                      workflowRun {
                        workflow {
                          name
                        }
                      }
                    }
                  }
                  ... on StatusContext {
                    context
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

type RawContext =
  | {
      __typename: "CheckRun";
      name: string;
      checkSuite: { workflowRun: { workflow: { name: string } } | null } | null;
    }
  | { __typename: "StatusContext"; context: string };

interface RawCommit {
  commit: { oid: string; statusCheckRollup: { contexts: { nodes: RawContext[] } } | null };
}

interface EarlierChecksData {
  repository: { pullRequest: { commits: { nodes: RawCommit[] } } };
}

/** The same name and workflow that `gh pr list` reports for the check. */
function checkNameOf(raw: RawContext): CheckName {
  if (raw.__typename === "StatusContext") return { name: raw.context };
  return { name: raw.name, workflow: raw.checkSuite?.workflowRun?.workflow.name ?? "" };
}

/** The checks of the pull request's latest commit, other than `head`, that GitHub ran any on. */
export function readEarlierChecks(cwd: string, number: number, head: string): CheckName[] {
  const variables = { owner: "{owner}", name: "{repo}", number };
  const data = graphql(cwd, EARLIER_CHECKS_QUERY, variables) as EarlierChecksData;
  const checked = data.repository.pullRequest.commits.nodes
    .filter(({ commit }) => commit.oid !== head)
    .map(({ commit }) => commit.statusCheckRollup?.contexts.nodes ?? [])
    .filter((contexts) => contexts.length > 0);
  return (checked.at(-1) ?? []).map(checkNameOf);
}
