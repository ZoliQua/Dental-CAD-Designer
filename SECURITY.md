# Security policy

*Magyar összefoglaló: [a lap alján](#magyar-összefoglaló).*

DenCAD handles scans of patients and makes files for manufacturing. A security problem can expose personal data or damage a restoration, so reports are welcome.

DenCAD is **not a certified medical device**. See the [Disclaimer](README.md#disclaimer).

## Supported version

Only the latest state of the `main` branch is supported. There are no fixes for older versions.

## Reporting a problem

1. Open this repository's **Security** tab on GitHub.
2. Click **Report a vulnerability** and describe the problem there. Only the maintainers can read it.

If the button is missing, open a normal issue that only asks for a private channel. **Do not put any details in it.**

Please include:

- the commit you used;
- the steps to repeat the problem;
- what an attacker could do with it;
- a small test file, if one is needed.

**Never attach a patient's scan, a case archive or a screenshot of a real case,** not even in a private report. Use synthetic data, for example a file from `test-fixtures/` outside `real-scans/`.

One person maintains this project, so no response time is promised.

## What counts as a security problem

- **Hostile files.** An STL, PLY or `.dqca` archive that runs code, reads or writes files it should not, or makes the program hang or crash.
- **Getting past quality control.** Any way to release a file although a gate failed and nobody acknowledged it, to acknowledge one of the three structural gates, or to make the QC document say something that is not true of the file.
- **Getting past the export check.** Any way to make the server release bytes it did not check, or treat a wrong file as the right one.
- **Access to the local server** from another computer, or from a website open in the browser.
- **Data leaving the computer.** Any request that sends a scan or case data somewhere the user did not choose.
- **Dependencies.** A known vulnerability in a package that DenCAD really uses.

A wrong shape or a wrong measurement without an attacker is a normal bug. Please open an issue for it, also without patient data.

## How the program is protected

### The full program (browser and local server)

The server is made for **one user on one computer**.

- It listens only on `localhost`, port 4100. Other computers cannot reach it there.
- `npm run dev` also starts the page's own server on `localhost`, port 5173. It passes requests on to the first one, and serves only the program's own files. It refuses the token file, the database and the stored scans. **Never start it with `--host`:** that opens it to your network, and it is a development tool, not a protected server.
- It answers only requests addressed to `localhost`, `127.0.0.1` or `[::1]`. This stops websites that point their own name at your computer (DNS rebinding).
- Every request that changes something needs a random token. It is created at the first start and kept in `apps/server/data/auth-token`, readable only by your user account.
- The token stops other websites from sending changes in your name (CSRF). It does not do more than that.
- STL and PLY files are read by strict parsers, which are tested with random and damaged input (`npm run test:fuzz`). The reader for `.dqca` archives checks checksums and has its own tests, but no such random testing.
- Before release, the server reads the exported bytes again and runs the QC gates itself. It cannot recalculate `contact`, `connectorCrossSection` and `ponticRelief`; the QC document marks them as attested by the browser.

**What is not protected:**

- **Other programs and other users on the same computer.** They can ask the server for the token, and reading needs no token at all: cases, scans and exported files are open to any local program.
- **Data on the disk.** Scans, cases and exports are stored unencrypted, in `apps/server/data/` and in the database. Use disk encryption and a separate user account, and make your own backups.
- **Unsaved work in the browser.** So that work survives a crash, the browser profile keeps an unencrypted copy of a case with unsaved changes: the case document and the case name, not the scans. Saving the case before you close the page removes it. If you close the page with unsaved changes, it stays, even if you save the case later, and the **Discard** button after a crash does not remove it either. To delete it, delete the site data of `localhost` in the browser's settings. This also deletes work that you have not saved.
- **Case archives (`.dqca`).** They contain the patient's scans, unencrypted. Their checksums reveal damage, but there is no signature: they do not prove who made the archive. Releases that come from an archive are marked as imported and unverified.
- **The shapes the server measures against.** The margin line, the inner surface and, for inlays, onlays and bridges, the prepared tooth come from the browser. For a crown the server compares the inner surface with the saved case and cuts the prepared tooth out of the stored scan again.
- **The case journal.** The browser writes it. The server does not prove, for example, that the enlargement factor matches the real blank.

**Never put the server on the internet,** and do not forward its port or place it behind a public proxy. Anyone who reaches it gets the token and the scans. Several users would need a real login first. The reasons are in [ADR-020](docs/adr/020-local-single-user-auth.md).

Do not start the server with `NODE_ENV=test`. That switches the token off.

### The client-only deployment

Without a server, the scans stay in the browser. Import, viewing and design run on your computer. The program uploads a scan only when it saves a case to its own server, and without a server no case can be opened.

It does send some requests to the host that delivered the page: it asks whether a server is there, asks for a token, and asks for the tooth library by tooth number. These contain no scan and no case data. The program loads nothing from third parties. The host still sees what every web host sees, such as your IP address.

You trust the host to deliver the unchanged program. Use only an address you trust.

### Error reports

The program has no telemetry. A diagnostic file is made only when you ask for it, and it is saved on your computer. It is built to leave out patient data ([ADR-019](docs/adr/019-telemetry-free-error-bundle.md)). Read it before you pass it on.

---

## Magyar összefoglaló

- **Támogatott változat:** csak a `main` ág legfrissebb állapota.
- **Bejelentés:** a GitHubon a **Security** fülön a **Report a vulnerability** gombbal, így csak a karbantartók látják. Ha nincs ilyen gomb, nyiss egy hibajegyet, amelyben csak privát csatornát kérsz, részletek nélkül. Válaszidőt nem ígérünk.
- **Soha ne csatolj betegtől származó szkent,** esetarchívumot vagy valódi esetről készült képernyőképet, privát bejelentéshez sem. Használj mesterséges adatot.
- **Biztonsági hibának számít** az is, ha egy fájl megkerüli a minőségellenőrzést vagy a szerver exportellenőrzését, és az is, ha egy ártó szándékú STL, PLY vagy `.dqca` fájl kárt okoz.
- **A szerver egy gépre és egy felhasználónak készült. Soha ne tedd ki az internetre.** Aki eléri, megkapja a hozzáférési tokent és a szkeneket.
- **Nem véd** az ugyanazon a gépen futó más programoktól és más felhasználóktól. Az adatok titkosítatlanul vannak a lemezen, az esetarchívumban, és a nem mentett eset másolata a böngésző profiljában is. Ez utóbbit a `localhost` webhelyadatainak törlésével lehet eltávolítani.
- **A szerver nélküli változatban** a szkenek a böngészőben maradnak, a program nem tölti fel őket.
- A DenCAD **nem minősített orvostechnikai eszköz**. Lásd a [jogi nyilatkozatot](README.hu.md#jogi-nyilatkozat).
