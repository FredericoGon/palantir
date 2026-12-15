# 06: Palantír shows why a ticket failed

**What to build:** a failed ticket in Palantír has one short line saying why, such as "Limit reached, resets 20:57", and the full message in its details. See the spec's "`isengard tickets` and Palantír". Paused tickets are ticket 07.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A failed ticket shows the line the spec gives for each kind of failure, and for `other` the first line of the message
- [ ] A reset time is shown in local time, with the date when it isn't today, and is left out when unknown
- [ ] The full message is in the ticket's details, shown as plain text whatever characters it holds
- [ ] A failed plan and a failed merge show the same line
- [ ] A ticket that succeeded after a failed attempt doesn't show the old failure as its current state
- [ ] Records from an older Isengard, without a failure, look as they do now
- [ ] The demo data has a ticket that hit a limit
- [ ] The page is checked in a browser at desktop and phone width
- [ ] `npm test` passes at the root
