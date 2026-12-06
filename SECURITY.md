# Security policy

## Supported versions

Security fixes go into the latest release on the `main` branch.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and
choose **Report a vulnerability**. Do not open a public issue.

Include what an attacker controls (a video, a project file, an imported timestamp list), the steps
to reproduce, the browser and version, and the impact you observed. You should receive an
acknowledgement within a week.

## Scope

Frameblind runs entirely in the browser. It has no server, accounts or stored credentials, sends no
telemetry, and fetches nothing but its own static files. Videos and project files stay on the
user's machine.

Relevant reports include, for example, a crafted project file, report or timestamp import that runs
script or reaches data it should not, or anything that sends a user's files or data off the device.
Bugs in a browser's own media decoders should go to the browser vendor.
