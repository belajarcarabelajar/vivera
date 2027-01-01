# Shop log

Writes one line per event. The shop server calls `startLog`; the file name comes from `LOG_NAME`.

- The log folder is shared. Files such as `app-admin.log` and `app-admin-000001.log` belong to the admin service, which cleans up after itself.
- Sizes are bytes on disk, in UTF-8. Customer names have accents, so a line can be longer on disk than it looks.
- A nightly backup job rewrites every file in place, so the modified time of a file says nothing about its lines.
- In a store, `append`, `rename` and `remove` happen completely or not at all. `write` does not: a power cut can leave half a file. Write a new file as `<final name>.tmp` and rename it.
- Our hosting panel sends a setting that nobody filled in as an empty string. That means "not set".
- Callers do not wait for `write` (see `src/orders.mjs`). Lines still have to land in the order of the calls.
