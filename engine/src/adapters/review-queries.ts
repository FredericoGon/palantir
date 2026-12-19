/* The GraphQL queries the reader sends: the same text as the saved ones in test/fixtures/review-comments. */

export const THREADS_QUERY = `query (
  $owner: String!
  $name: String!
  $number: Int!
  $first: Int!
  $commentsFirst: Int!
  $after: String
) {
  viewer {
    login
  }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          path
          line
          originalLine
          subjectType
          isResolved
          isOutdated
          comments(first: $commentsFirst) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              id
              body
              url
              createdAt
              viewerDidAuthor
              diffHunk
              author {
                login
              }
              pullRequestReview {
                id
                state
              }
            }
          }
        }
      }
    }
  }
}
`;

export const THREAD_COMMENTS_QUERY = `query ($thread: ID!, $first: Int!, $after: String) {
  node(id: $thread) {
    ... on PullRequestReviewThread {
      comments(first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          body
          url
          createdAt
          viewerDidAuthor
          diffHunk
          author {
            login
          }
          pullRequestReview {
            id
            state
          }
        }
      }
    }
  }
}
`;

export const REVIEWS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          body
          state
          submittedAt
          url
          createdAt
          viewerDidAuthor
          author {
            login
          }
        }
      }
    }
  }
}
`;

export const COMMENTS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(first: $first, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          body
          url
          createdAt
          viewerDidAuthor
          author {
            login
          }
        }
      }
    }
  }
}
`;
