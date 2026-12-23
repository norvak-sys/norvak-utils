# Changelog

## 2.2.0

- Support right-click access to native IMG and CSS-background Reel covers.
- Cache Reel candidates by shortcode with bounded retention and dimension deduplication.
- Validate decoded Reel dimensions and aspect ratio before asynchronous upgrades.
- Include runtime version in diagnostics.
- Add dependency-free regression tests for cache, candidate selection and asynchronous image handling.
- RC.1 user live test confirmed CSS covers up to 3216 × 5712; original upload resolution is not guaranteed.

## 2.1.0

- Group related image variants and compare cache, DOM and srcset candidates.
- Bound cache with TTL and LRU eviction.
- Validate HTTPS CDN hostnames.
- Support JSON XHR responses and bounded fetch inspection.
- Add console diagnostics and GitHub update metadata.
- User-reported Instagram smoke test successful; broader browser validation pending.
