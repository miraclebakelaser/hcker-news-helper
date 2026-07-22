# hcker.news helper

The official companion browser extension for [`hcker.news`](https://hcker.news), an unofficial [Hacker News](https://news.ycombinator.com) (HN) interface. This minimal extension enables HN actions such as voting, favoriting, flagging, hiding, and replying directly on `hcker.news`.

Built by the creator of `hcker.news`. Not affiliated with Hacker News or Y Combinator.

## Features

Once installed, you can use your HN account directly on `hcker.news` to do the following:

|          | Story | Comment |
| -------- | :---: | :-----: |
| Upvote   |   ✓   |    ✓    |
| Downvote |   —   |    ✓    |
| Favorite |   ✓   |    ✓    |
| Flag     |   ✓   |    ✓    |
| Hide     |   ✓   |    —    |
| Reply    |   ✓   |    ✓    |

|                                                 Without helper                                                 |                                              With helper                                              |
| :------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------: |
| [![hcker.news without helper action controls](docs/images/without_helper.png)](docs/images/without_helper.png) | [![hcker.news with helper action controls](docs/images/with_helper.png)](docs/images/with_helper.png) |

Additionally, clicking the extension button opens the matching `hcker.news`
page from within an HN thread or `hcker.news` itself from
anywhere else.

## Install

### Chrome

Get it from the
[Chrome Web Store](https://chromewebstore.google.com/detail/hckernews-helper/gmjagaoeamlgphlhaejhhgpliecjolbb).

### Firefox

Get it from
[Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/hcker-news/).

## Use

To use the extension, log in to HN in the same browser context.

Once you're logged in, open [`hcker.news`](https://hcker.news).

Supported HN actions will appear in the `hcker.news` UI, just as they do on HN.

Note: by “browser context,” I mean an incognito window, a Firefox Multi-Account Container, or just a regular browser session. When using a Firefox Multi-Account Container or an incognito window, an action may briefly open an HN tab in the background.

## Permissions and Privacy

The extension makes network requests only to `news.ycombinator.com`. It
sends no data to the developer or to anyone else, and contains no analytics
or telemetry.

The extension is designed for least privilege: its only API permission is
`storage`, and its host access is limited to `news.ycombinator.com` and
`hcker.news`. It cannot read your cookies (even HN's), your browsing history,
or anything on any other site.

Here's what the extension does with that access:

- [`news.ycombinator.com`](https://news.ycombinator.com)
  - When you open `hcker.news`, `GET /` reads the username for your browser's
    current HN session.
  - When you click an action on `hcker.news`, `GET /item?id=<item-id>` finds
    the HN action URL containing its required `auth` token, then the extension
    follows that URL (`/vote`, `/fave`, `/flag`, or `/hide`) to perform the
    action.
  - When you submit a reply on `hcker.news`, `GET /reply?id=<parent-id>` or
    `GET /item?id=<story-id>` loads the HN reply form and its required token,
    then `POST /comment` submits it.
  - When a result page doesn't confirm an action succeeded,
    `GET /item?id=<item-id>` runs again to verify it.
  - All these requests carry your HN cookies directly to HN, sent by
    your browser. The extension does not read or store them.
  - In a Firefox Multi-Account Container or private window, background
    requests can't use your HN cookies, so a content script on
    `news.ycombinator.com` performs the same requests from within an open HN
    page instead.

- [`hcker.news`](https://hcker.news)
  - Enables account action buttons in the `hcker.news` interface.
  - Provides your detected HN username to the current `hcker.news` page so
    the interface can display which account is active. This uses local browser
    page messaging; the extension does not send the username in a network
    request.

In order to allow you to undo your actions, the extension stores the detected
HN username as an account key, together with current action states and HN item
IDs, in local browser storage. This state never leaves your device.

## Build from source

Clone this repository, then run `bun install --frozen-lockfile`.

Run `bun run check` to verify the checkout.

- Chrome: run `bun run build`, open `chrome://extensions`, enable `Developer
mode`, click `Load unpacked`, and select `.output/chrome-mv3`.
- Firefox: run `bun run build:firefox`, open
  `about:debugging#/runtime/this-firefox`, click `Load Temporary Add-on...`, and
  select `.output/firefox-mv3/manifest.json`.

## Feedback and contributing

The extension is intentionally minimal – it only brings HN account actions to
hcker.news, so feature requests outside that scope will likely be declined.
Pull requests are not accepted. If you've found a bug, please post an issue
with your browser and reproduction steps.

### Bug reports

Bug reports are welcome via [issues](../../issues). Before opening one, search
existing issues and confirm the problem still occurs in the latest extension
version. Please include your browser and browser version, extension version,
and steps to reproduce. I'll take a look when I can, but fixes and support
aren't guaranteed.

### Security issues

Please report security issues by emailing
[support@hcker.news](mailto:support@hcker.news) instead of filing a public
issue.

## Source-available terms

The source code is provided for transparency and auditability. You may read it,
build it, modify it locally, and use locally built versions for testing and
review. Redistributing or republishing this code or
derived extensions is not permitted. All other rights are reserved. The
software is provided "as is", without warranty of any kind, and the author
accepts no liability for its use.
