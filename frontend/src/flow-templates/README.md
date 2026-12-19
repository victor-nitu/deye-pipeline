# Flow templates

Each child directory contains a template's index.jsx and its own assets.
Vite discovers these directories at build time. Export a unique, stable
`template` object with `id`, `name`, and numeric `order` plus a default React
component. Classic Flow uses order 0 and is the fallback. Use positive order
values for additional templates. Keep each folder independent of sibling
templates and import its assets with relative paths.

The dashboard owns polling, settings, translation and the card. The component
receives the output of readings.js, including the original flow in watts,
capacity in kW, localized labels, formatted values, and the balance gap.
The gap is the signed residual of solar + grid + battery − home total.
Grid import and battery discharge are positive. Missing readings stay unknown.

Shared runtime files are Display.jsx, Wire.jsx and readings.js. Templates
depend on React, lucide-react and the dashboard's Tailwind theme. Wire takes
a path in the direction of positive power and reverses it for negative power.
Use the shared runtime when packaging a folder for another build.
