# X Follow Review

A local Manifest V3 Chrome extension prototype. It reads the currently signed-in X tab and stores scan results in `chrome.storage.local` in the browser.

## Load in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Open X and sign in normally. No X password or token is requested by the extension.
5. Pin **X Follow Review** and use it while an X page is active.

## Modes

- **My follows:** open your profile’s `/following` page and scan it.
- **Common with A:** capture your own following list, open A’s `/followers` page, then scan. The extension intersects both lists by username.
- **Inactive:** open your own `/following` page and scan. The extension opens each profile’s `/with_replies` timeline in an inactive tab, reads the latest visible post or reply timestamp, and flags accounts outside the selected 1- or 2-year window.

Set the default label to Keep or Unfollow, then adjust individual rows. An unfollow run requires a confirmation in the popup, runs only against the currently open Following page, and can be paused or stopped. The default cadence is a two-second delay between actions, ten actions per batch, and a one-minute batch cooldown. The queue stops if a rate-limit or temporary-action warning appears.

## Prototype limitations

- X changes its page markup often. Scanning depends on the current `UserCell` and button labels used by X.
- Activity checks can only see posts or replies returned in the signed-in profile page. “No recent post/reply found” is a signal, not proof of no X activity.
- For a cross-account list, the page must be accessible to the signed-in account. Deleted, suspended, protected, or otherwise unavailable accounts can be skipped or reported as unknown.
- The extension uses X’s existing page session and does not upload list data. Chrome storage can be cleared with the button in the popup or through Chrome’s extension settings.
- X’s published rules currently restrict automated unfollowing. This prototype does not claim policy approval or guarantee against account restrictions.
