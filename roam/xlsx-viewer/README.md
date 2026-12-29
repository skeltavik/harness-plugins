# XLSX Viewer

Open an `.xlsx` file from Pi Roam Files or a file link in a conversation. Switch worksheets with the tabs or the list at the start of the tabs. Search all columns or a selected column, click a heading to cycle through ascending, descending and original order, and select any cell to read its full value and formula. Toggle the first row as a header when necessary. Use the normal Files download button to save the original.

This is a read-only table preview in the browser, using the existing Files permissions and one-time download. It never writes to the original. It displays visible rows and columns containing values, using Excel row numbers and column letters. It shows stored formula results where present, without evaluating formulas or loading external data. Charts, drawings, merged layout and exact Excel styling are not rendered. Dates, percentages, numbers and common currencies use approximate locale-aware formats. No encrypted files. Limits: 16 MiB per workbook download or XML part, 48 MiB of relevant XML in total, 250,000 cells per sheet. Larger files can still be downloaded in Files.

The viewer uses Elanor tabs, table, search, dropdowns and controls, follows Pi Roam’s light and dark themes, and supplies English and Dutch labels. The runtime reads standard single-disk ZIP32 workbooks in a browser with `DecompressionStream("deflate-raw")`. Only tests use `fflate` to create fixtures.

From the repository root, run `npm run deps -- roam` and `npm run check -- roam` (Chromium).
