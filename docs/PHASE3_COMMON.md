# Phase 3 rules (all page agents)

Read first, in this order: docs/FRONTEND_BUILD_PLAN.md, docs/API_READS.md, nexus-backend/README.md (routes table,
"Who must prove what"), nexus-backend/src/lib/schemas.ts (exact request bodies), mocks/README.md, js/kinlo-app.js,
css/app.css, routes.json.

- Edit ONLY the files your brief gives you. js/kinlo-app.js, css/app.css, routes.json, dev_server.py and all backend
  code are read-only: if you need a change there, do without it and list the exact change in your report.
  Page-specific CSS goes in a <style> block in your page or a new css/<area>.css you own.
- Use KinloApp for every API call, the auth/role/status guard, sign-out, the user menu, toasts and modals.
  No alert(), no fake success, no invented numbers. Show real loading, empty and error states.
- Request bodies must match schemas.ts field names exactly. Response shapes come from docs/API_READS.md and the
  route files. If a field you need does not exist in the backend, don't fake it: leave it out and report it.
- Mocks: add the mock files your pages need under mocks/ (see mocks/README.md), shaped exactly like the real
  responses, including error variants. Mock ownership is in your brief; never overwrite another area's mock file.
- Local server: run your own dev server on YOUR port (`python3 dev_server.py <port>`, in the background) and run
  tests with `KINLO_BASE_URL=http://localhost:<port>`. Stop only the server you started. Port :3000 has an old
  stale server: never use it, never stop it.
- Tests: write Playwright tests in your own tests/test_<area>.py (mock variants via the kinlo_mock cookie) covering
  every page and every state (signed out, wrong role, each relevant creator status, empty, error, success). Run the
  whole suite at the end: `KINLO_BASE_URL=http://localhost:<port> python3 -m pytest -q tests`. Other agents are
  adding tests in parallel; only fix failures in your own files and report others.
- Check every page at 1440px and 390px wide (no horizontal overflow, usable on a phone) and with no console errors.
- Visible brand is Kinlo. Plain, honest copy; no "top 1%", "guaranteed", fake SLAs or counters.
- Do not commit, push or delete tracked files.
- Final report (short): pages built, what each calls, mock files added, test summary line, anything you could not do,
  and any change you need in a read-only file.
