# Lessons

- In `engine/test/run.test.ts`, a test that calls `run()` twice for the same ticket must first delete the ticket's branch locally and on `origin` (`git push origin --delete <branch>`); otherwise the second run skips the ticket as "awaiting review" and writes no records.
