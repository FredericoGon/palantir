# The private network decides who can use Palantír

Palantír could be used only from the computer it runs on. That stops working when it runs on a home server, because every device is then another device.

Palantír accepts the addresses the developer lists, and has no login of its own. It still listens only on its own computer, so a private network tool on that computer has to pass requests to it. That tool decides which devices get in. Every button works from every device that does.

Each request is checked against the list, including those that only read. Without that check, another website could point its own name at Palantír and read project data through the developer's browser.

## Considered options

- **A password in Palantír**: rejected because the private network already admits only the developer's devices. Storing a password and keeping sessions would add code that is easy to get wrong.
- **Listening on the home network**: rejected because any device on the Wi-Fi could then start agents and merge pull requests.
- **Keeping some buttons, such as Merge, on Palantír's own computer**: rejected because a home server has no screen where they could be pressed.
- **Trusting user names the private network tool adds to requests**: rejected because it ties Palantír to one tool, and other programs on the same computer could forge them.

## Consequences

Anyone holding an unlocked device on the private network can press every button. Palantír must never be exposed to the public internet.

Actions that open a window on Palantír's computer make no sense elsewhere, so other devices don't get them.
