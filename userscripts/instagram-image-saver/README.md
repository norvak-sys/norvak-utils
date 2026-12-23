# NORVAK Image Saver – Instagram

Restores native image right-click access and selects the highest available image variant exposed to the browser. Original upload resolution is not guaranteed.

## Installation

Install Tampermonkey, then [install the userscript](https://raw.githubusercontent.com/norvak-sys/norvak-utils/main/userscripts/instagram-image-saver/instagram-image-saver.user.js). Reload Instagram, open a post and right-click its image, or right-click a Reel cover in the profile overview. Reel covers may be native images or CSS backgrounds. If a replacement is still loading, wait and right-click again.

## Reel covers

The script associates observed image candidates with Reel shortcodes and checks decoded dimensions before upgrading Reel images. It retains the existing cover when a candidate fails validation. Right-click again if an asynchronous replacement is still loading. Only variants exposed to the browser are available; video downloads and bulk scanning are not supported.

## Privacy and limitations

No telemetry, external dependencies or additional API requests for discovery. The script observes Instagram responses in the page and retains image URLs in a bounded in-memory cache. Selecting an image can trigger a normal CDN image request. Instagram changes may break compatibility. Save only content you are authorized to save. Not affiliated with Instagram or Meta.

## Diagnostics

Use `NorvakImageSaver.debug(true)`, `NorvakImageSaver.stats()`, `NorvakImageSaver.clear()` or `NorvakImageSaver.enable(false)` in the page console. The stats output includes the runtime version and Reel cache size. Reload to remove installed hooks.

License: MIT (see repository LICENSE).
