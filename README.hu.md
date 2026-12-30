# 🦷 DenCAD - Dental CAD Designer

**Önállóan futó fogászati CAD webalkalmazás intraorális szkennek (STL/PLY) megjelenítésére, valamint koronák, inlay/onlay betétek és hidak tervezésére.**

🇬🇧 *English description: [README.md](README.md)*

**Licenc:** [Apache 2.0](LICENSE) · **Szerző:** Dul Zoltán · **Technikai dokumentáció (angol):** [docs/TECHNICAL.md](docs/TECHNICAL.md) · **Hivatkozás:** [CITATION.cff](CITATION.cff)

A DQ ökoszisztéma része; önállóan fut, és úgy készül, hogy később modulként integrálható legyen a React-Odontogram-Modul és a React-Dental-CBCT-Viewer mellé.

> **Vezérelv: pontosság a sebesség előtt.** Minden geometriai eredménynek klinikailag megbízhatónak kell lennie. Egy hosszú számítás folyamatjelzővel elfogadható; egy csendben hibás preparációs határvonal nem.

> **Állapot: MVP-szinten funkcionálisan kész és béta-kész.** A [`PLAN.md`](./PLAN.md) összes eredetileg tervezett fázisa (0–8) elkészült, az MVP utáni 9–15. fázissal együtt — a teljes út a szken importjától a restaurátum megtervezésén és a QC-n át a gyártási átadásig, plusz egy megszilárdító fázis. A repóban minden eredmény **fixture-alapon bizonyított**: az átvétel szintetikus, zárt alakú fixture-ökön van igazolva. A valós intraorális szkeneken való certifikáció és egy technikus-béta a nyitott, folyamatban lévő tételek. Ez nem minősített orvostechnikai eszköz (lásd [Jogi nyilatkozat](#jogi-nyilatkozat)).

## Funkciók

- **Import** — STL (bináris + ASCII) és PLY (bináris LE/BE + ASCII), mesh-előfeldolgozó pipeline-nal (csúcspont-összevonás, degenerált háromszögek eltávolítása, orientáció-javítás, statisztikák), kötelező mértékegység-megerősítéssel (az STL nem hordoz mértékegységet), és egy megkeményített parserrel, amely a hibás/rosszindulatú fájlokat elutasítja ahelyett, hogy lefagyna vagy összeomlana
- **Teljes 3D nézegető** — forgatás/mozgatás/nagyítás, szabványos nézetek, árnyalási módok, drótváz, kijelölés, jelenetfa; a render-only decimált LOD-másolatok reszponzívan tartják a felületet anélkül, hogy valaha a Float64 mérvadó adathoz nyúlnának
- **Elemzőeszközök** — pont-pont mérések (BVH-gyorsítással), felület-felület távolság-hőtérképek, keresztmetszetek kitöltött záró felületekkel és SVG-exporttal
- **Mesh-javítás** — komponensek eltávolítása, non-manifold élek szétválasztása, kis lyukak tömése — mindig kifejezett felhasználói megerősítéssel, soha nem csendben
- **Geometriai kernel** — halfedge topológia, diszkrét görbület (átlag-, Gauss-, főgörbületek), geodetikus utak, a mesh felületére illesztett köbös spline-ok, SDF-offszetek, marching cubes, és garantáltan manifold boole-műveletek
- **Restaurátum-tervezés** — eset-előkészítés FDI-fogtérképpel; preparációs határvonal (κ2 gerinc automatikus felismerése + teljes kézi szerkesztő); behelyezési tengely élő alámenős-hőtérképpel; és a teljes tervezési pipeline **koronákra, inlay/onlay betétekre és hidakra** (belső/cementrés-felület, anatómia-elhelyezés, RBF-morfolás, héj-boole, szabadkézi szobrászat; hidaknál per-pillér illeszkedés, pontic ínyi felület és terület-kapuzott összekötők) — mind verziózott, checksummal ellenőrzött klinikai anyagprofilok alapján, amelyek esetenként egy élő **anyagválasztóval** (standard cirkónia, lítium-diszilikát / e.max) választhatók, és a vastagsági és összekötő-minimumaik közvetlenül a QC-kapukba kerülnek
- **QC-kapuk** — vízzáróság, manifoldság, önátmetszések (valódi geometriai ellenőrzés: BVH-gyorsított háromszög–háromszög metszésvizsgálat a teljes mesh-en, nem topológiai proxy), minimális falvastagság, széli záródás eltérése, beültetési penetráció, összekötő-keresztmetszet, pontic ínytávolság, csúcslefedettség, varrat-diéderszög. A kapuk blokkolják az exportot; a szerkezeti kapuk (vízzáróság/manifoldság/önátmetszés) soha nem vehetők tudomásul, a lágy kapuk tudomásulvétele pedig naplózott — sosem csendes megkerülés
- **Gyártási export és átadás** — determinisztikus vízzáró bináris STL (topológiából igazolt kifelé mutató normálisok, dokumentált Float32-szűkítési korlát) és opcionális PLY; egy **QC-nyomonkövethetőségi dokumentum** (sémaellenőrzött JSON + PDF-kész HTML négy nyelven), amely rögzíti minden kapu eredményét, a paramétereket, a profilverziót, a kernelverziót és a napló-hasht; valamint egyfájlos **eset-archívum** (szkenek + napló + beállítások) integritás-manifesttel, támogatáshoz és labor-közti átadáshoz
- **Független szerveroldali újravalidálás** — a backend újraparse-olja **pontosan az exportált bájtokat**, a Node-kernellel újrafuttatja az összes QC-kaput a szerveroldalon feloldott (registry-hez rögzített) küszöbökkel, és csak tiszta átmenetre adja ki a fájlt; bármely kliens/szerver eltérés kemény hiba diagnosztikai csomaggal. Azokat a kapukat, amelyeket a szerver nem tud a bájtokból újraszámolni, *kliens-attesztáltként* jelöli — sosem teljes tekintélyű átmenetként
- **Esetmentés és helyreállítás** — teljes tervezésilépés-napló (visszavonás/újra, bármely lépésnél újranyitható), tartalomcímzett, megváltoztathatatlan szkentárolás, és összeomlás-biztos helyi automatikus mentés állapot-azonos helyreállítással tisztátalan leállás után
- **Produktivitás és robusztusság** — billentyűparancsok + parancspaletta egyetlen akció-regiszteren, első indítású bevezető túra, telemetria-mentes / PHI-mentes helyi hibajelentő csomag, és helyi egyfelhasználós hitelesítés minden módosító útvonalra

## Architektúra

```
React UI héj (panelek, i18n, téma)
        │  zustand snapshotok
Engine (imperatív TS — SceneManager / ToolManager / CaseStore, Three.js, Float32 render-másolatok)
        │  Comlink RPC, transferable bufferek
Geometriai workerek (Web Worker pool)
   ├─ kernel  — tiszta TypeScript, Float64: halfedge, görbület, geodetikus utak, spline-ok, BVH
   ├─ manifold-3d (WASM) — boole-műveletek, javítás, garantáltan manifold kimenetek
   └─ io      — STL/PLY beolvasás és kiírás
        │  REST + WebSocket
Node.js backend (Fastify + Prisma + SQLite) — esetek, fájlok, fogkönyvtár,
független export-újravalidálás ugyanazzal a kernellel
```

### A repó felépítése

| Útvonal | Tartalom |
|---|---|
| `apps/client/` | React UI + imperatív engine (Three.js csak itt él) |
| `apps/server/` | Fastify + Prisma + SQLite; export-újravalidálás |
| `packages/kernel/` | Float64 geometriai mag — tiszta TS, se DOM, se Three.js |
| `packages/kernel-workers/` | Worker belépési pontok (Comlink), böngésző és Node |
| `packages/io/` | STL/PLY parserek/kiírók — tiszta TS |
| `packages/cad-pipeline/` | Restaurátum-tervezési lépések + QC-kapuk |
| `packages/clinical-profiles/` | Verziózott anyagprofilok (JSON, sémaellenőrzött) |
| `packages/tooth-library/` | Programmal generált fog-anatómia (verziózott assetek) |
| `packages/traceability/` | QC nyomonkövetési dokumentum (JSON-séma + HTML) |
| `packages/shared-types/` | CaseDocument, Operation, QcReport |

## Dokumentáció

- [**Technikai dokumentáció**](docs/TECHNICAL.md) (angol): a kernel, a korona-, inlay/onlay- és hídfolyamat, az offsetek és hibakorlátaik, a pontikok és konnektorok validálása, minden QC-kapu, a szerveroldali újravalidálás, és hogy mi bizonyított és mi nem.
- [`PLAN.md`](./PLAN.md): fázisok, átvételi kritériumok, klinikai adatmodell.
- [`docs/adr/`](docs/adr/): architekturális döntések.
- [`docs/demos/`](docs/demos/): fázisonként a mért átvételi eredmények és a nyitott tételek.
- [`docs/CHANGELOG-kernel.md`](docs/CHANGELOG-kernel.md): minden kernelverzió és az általa okozott numerikus változás.

## Első lépések

### Előfeltételek

- Node.js **>= 23.6** (lásd `engines.node` a `package.json`-ban)
- [Git LFS](https://git-lfs.com/) — a `test-fixtures/**/*.stl` és `*.ply` fájlok LFS-ben tárolódnak; futtasd egyszer a `git lfs install`-t, majd klónozz normálisan (vagy `git lfs pull`, ha az LFS telepítése előtt klónoztál)

### Telepítés

```bash
git clone https://github.com/ZoliQua/Dental-CAD-Designer.git
cd Dental-CAD-Designer
npm install
npm run dev
```

Az `npm install` lefuttatja az `apps/server` `postinstall` lépését (`prisma generate`). A szerver SQLite fejlesztői adatbázisa az első indításkor automatikusan létrejön: az `npm run dev` létrehozza az `apps/server/.env` fájlt az `.env.example`-ből, ha hiányzik, és lefuttatja a `prisma migrate deploy`-t az API indulása előtt — friss klónon nincs szükség kézi migrációra.

### Parancsok

```bash
npm run dev               # kliens + szerver + workerek (Vite az 5173-on, API a 4100-on)
npm run build             # produkciós build (minden workspace)
npm test                  # teljes Vitest teszthalmaz (kernel, io, pipeline, szerver)
npm run test:kernel       # csak kernel — a leggyorsabb kör geometriai munkához
npm run test:golden       # golden-fájl regressziós tesztek (test-fixtures Git LFS-ből)
npm run test:e2e          # Playwright tervezési-folyamat tesztek (chromium)
npm run lint && npm run typecheck
```

A fixture-ök a `test-fixtures/` mappában élnek (Git LFS). Ha a golden tesztek „Git LFS pointer file" hibával buknak, futtasd a `git lfs pull`-t. Az `npm run test:e2e` saját `npm run dev` példányt indít, hacsak nem fut már egy a `http://localhost:5173` címen.

## Telepítés webre (csak kliens mód)

A kliens önállóan, statikus oldalként is telepíthető — a repó tartalmazza az `apps/client/vercel.json` fájlt Vercelhez (a projekt **Root Directory** beállítása legyen `apps/client`; a telepítési lépés a repó gyökerében futtatja az `npm ci`-t, hogy a workspace-csomagok feloldódjanak).

Egy statikus telepítésnek **nincs backendje**. Induláskor a kliens lekérdezi a `GET /api/health` végpontot; ha nem válaszol szerver, egyértelműen jelzett **csak kliens módba** vált:

- **Teljesen a böngészőben működik:** STL/PLY import és előfeldolgozás, a 3D nézegető, mérések, hőtérképek, metszetek, görbület, javítás és restaurátum-tervezés — a Float64 kernel és a manifold-3d WASM Web Workerekben fut.
- **Letiltva, látható indoklással:** esetek (megnyitás/létrehozás/mentés), eset-archívumok és a gyártási export — gyártási fájl csak azután adható ki, hogy a szerver újraellenőrizte pontosan a kiadott bájtokat, így szerver nélkül nem adható ki.

A szerver szándékosan **nem** telepíthető így a nyilvános internetre: loopbackre kötött, helyi egyfelhasználós szolgáltatás, amelynek hitelesítési bootstrap végpontja bárkinek kiadja a tokent, aki eléri ([ADR-020](docs/adr/020-local-single-user-auth.md)), és betegszkeneket tárol. Távoli felhasználók kiszolgálásához előbb valódi többfelhasználós hitelesítés kell. A teljes alkalmazáshoz futtasd helyben: `npm run dev`.

## Mérnöki alapelvek

- **Float64 mindenhol a kernelben.** Float32 csak a render-másolatokban létezik. A preparált csonkok ~10 mm-es objektumok 50 µm-es részletekkel; a láncolt Float32-műveletek látható hibát halmoznak fel.
- **Determinizmus.** Azonos bemenetek + paraméterek + kernelverzió ⇒ bitre azonos kimenetek. Nincs seed nélküli véletlenszerűség, nincs óraidő a számításokban.
- **Naplózott műveletek.** Minden destruktív művelet rögzítésre kerül (név, paraméterek, bemeneti/kimeneti hash-ek); a napló visszajátszása azonos hash-eket ad — CI ellenőrzi.
- **A QC-kapuk blokkolják az exportot.** Vízzáróság, manifoldság, önátmetszések, minimális falvastagság, összekötő-keresztmetszet, széli záródás eltérése, beültetési penetráció, pontic ínytávolság, csúcslefedettség, varrat-diéderszög. A lágy kapuk naplózott figyelmeztetéssel tudomásul vehetők; a szerkezeti kapuk soha nem — és semmit nem kerülünk meg csendben.
- **Kettős validálás pontosan a bájtokon.** A szerver újraparse-olja az exportált fájlt, a Node-kernellel újrafuttatja az összes QC-kaput a registry-hez rögzített küszöbökkel, és csak tiszta átmenetre adja ki; az eltérés kemény hiba. Bármely, a bájtokból nem újraszámolható kaput *kliens-attesztáltként* jelöl — sosem teljes tekintélyű átmenetként.
- **Dokumentált hibakorlátok.** Minden közelítő algoritmus (SDF-offszetek, marching cubes) dokumentálja a hibakorlátját, és megjeleníti a QC-riportban; a mérési hibák „fail closed" módon buknak (egy érvényes minta nélküli kapu bukik, sosem megy át egy segédértéken).
- **Nincs csendes adatmódosítás vagy adatvesztés.** A mértékegység-átskálázás, mesh-javítás és normális-átfordítás kifejezett megerősítést és naplóbejegyzést igényel; az automatikus mentés/helyreállítás és az esetmentés védve van a keresztezett-eset felülírás és a tisztátalan leállás okozta vesztés ellen.

Lásd a [`PLAN.md`](./PLAN.md)-t a fázisokhoz, átvételi kritériumokhoz és a klinikai adatmodellhez, valamint a [`CLAUDE.md`](./CLAUDE.md)-t a teljes mérnöki invariánsokhoz.

## Ütemterv

Az összes tervezett fázis elkészült; az alkalmazás MVP-szinten funkcionálisan kész és béta-kész.

| Fázis | Tartalom | Állapot |
|---|---|---|
| 0 | Alapozás: monorepo, nézegető héj, szerver, worker pool, manifold WASM, CI | ✅ kész |
| 1 | Import és nézegető (M1 „Megbízható nézegető") | ✅ kész |
| 2 | Geometriai kernel mag: hash-elés, halfedge, görbület, geodetikus utak, spline-ok, offszetek | ✅ kész |
| 3 | Eset-előkészítés, preparációs határvonal, behelyezési tengely (M3 „Határvonal-mester") | ✅ kész |
| 4 | Koronatervezés (M4 „Első korona") | ✅ kész |
| 5 | Inlay / onlay | ✅ kész |
| 6 | Híd (M6 „Többtagú") | ✅ kész |
| 7 | Export és gyártási átadás (M7 „Átadás") | ✅ kész |
| 8 | Csiszolás és megszilárdítás | ✅ kész |
| 9 | Tervezés az eset valódi geometriáján (M9 „Case-true", [ADR-022](docs/adr/022-design-inputs-from-the-case-geometry-provenance.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-9.md](docs/demos/phase-9.md) |
| 10 | A korona a valódi szkenen (M10, [ADR-023](docs/adr/023-closed-prep-die-from-an-open-scan-and-cervical-fit.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-10.md](docs/demos/phase-10.md) |
| 11 | A könyvtári sablon valódi margókon (M11, [ADR-024](docs/adr/024-fold-free-emergence-outline-and-axis-tie-break.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-11.md](docs/demos/phase-11.md) |
| 12 | A könyvtári sablon illesztése valódi margóra (M12, [ADR-025](docs/adr/025-continuous-outline-height-and-adaptive-cervical-ring.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-12.md](docs/demos/phase-12.md) |
| 13 | Ellenőrzött kontaktok és illesztési tartalék a valódi koronán (M13, [ADR-026](docs/adr/026-verified-contact-targets-and-ring-split-tolerance.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-13.md](docs/demos/phase-13.md) |
| 14 | A korona magassága a szomszédokból, a kontakt a klinikai sávjában (M14, [ADR-027](docs/adr/027-crown-height-from-the-neighbours-occlusal-level.md)) | ✅ kész — nyitott tételek: [docs/demos/phase-14.md](docs/demos/phase-14.md) |
| 15 | Marószerszám-kompenzáció; a belső felület hullámos margón (M15, [ADR-028](docs/adr/028-milling-tool-compensation-of-the-intaglio.md), [ADR-029](docs/adr/029-the-intaglio-follows-a-wavy-margin.md)) | ✅ szoftveresen kész, **gépen nem bizonyított** — nyitott tételek: [docs/demos/phase-15.md](docs/demos/phase-15.md) |

**Az MVP óta:** élő többanyagos anyagválasztó (cirkónia / e.max), valódi geometriai önátmetszés QC-kapu (a korábbi manifold-topológiai proxy helyett — kernel 0.27.0), és csak kliens módú statikus webes telepítés. A 9. fázis 1. feladata ([ADR-022](docs/adr/022-design-inputs-from-the-case-geometry-provenance.md)) óta a QC-bemenetek jelölik a származásukat. A helyettesítő bemeneteket a felület jelzi, és az ezeken mért QC-kapu tudomásulvételig nem mehet át. A 3. feladat (kernel 0.28.0) óta a korona és az inlay szomszédjai oldalanként egy kattintással rögzíthetők az eset saját ívszkenjéből. Megerősítés után a szemközti ívszken a korona antagonistája lehet. A proximális kontakt kaput így a páciens geometriáján mérjük. Az onlay lefedési síkja továbbra is jelzett helyettesítő. A 4. feladat óta a felület megmutatja a fog fogkönyvtári anatómiáját: ellenőrzötten, a forrás megjelölésével. A beépített sablon helyett kiválasztható, de amíg nincs a margóhoz illesztve, kísérleti. Az 5. feladat (kernel 0.29.0) óta a fogatlan gerinc csúcsvonalát az íny-szkenből illesztjük. A 6. feladat (kernel 0.30.0) óta a híd az esetből épül: a preparált szkenből, a megerősített szélekből, a közös tengelyből és az íny-szkenből. A rögzített demonstrációs híd ettől kezdve explicit demó mód, amelynek QC-je mindig zártan elbukik, így soha nem exportálható. A 7. feladat (kernel 0.31.0) a valódi felületen végigfutó e2e-kkel zárja a fázist, és javítja a közel egysíkú lapokon jelentett hamis önmetszéseket. A 10–14. fázis (kernel 0.32–0.45) óta a korona a teljes, nyitott ívszkenen is végigtervezhető: a szkenből zárt, tanúsított csonk készül, a könyvtári sablon 50 µm-en belül illeszkedik a valódi margóra, minden kontakt célpontja a szomszéd valódi felületén ellenőrzött, antagonista nélkül pedig a korona magasságát a szomszédok okkluzális szintje adja. A részletek a [technikai dokumentációban](docs/TECHNICAL.md) és a fázisonkénti demókban vannak. A 15. fázis (kernel 0.46–0.47) óta a mart korona belső felülete csak ott bővül, ahová a választott gömbvégű maró nem fér be, és minden új korona és híd belső felülete követi a hullámos margót. Két új koronakapu méri, mennyi anyagot hagyna bent a maró (`toolAccess`), és mennyire tér el a belső felület a szándékolt cementréstől (`cementGap`).

**A mart korona gépen nem bizonyított.** Marás előtt:

- A szerzőnek még próbakoronákat kell marnia, és ellenőriznie kell a felfekvésüket. Addig labor ne használja.
- Valódi *preparált* fog nem állt rendelkezésre. A valódi mérések egyetlen ív preparálatlan 11-es, 12-es és 21-es fogán készültek.
- A CAM-szoftver és ez a program közül csak az egyik kompenzálhat a szerszámra.
- A cirkónia 1,10–1,40-es nagyítási tartománya helykitöltő érték. Ellenőrizni kell a tömbök címkéjén.
- Ismert korlátok: néhány éles margósarkot és megdőlt hídpillért a program elutasít; durva rácsnál a `cementGap` kapu elbukik; a preparálatlan fogak az 1,0 mm-es maróval nem érik el a `toolAccess` 25 µm-es határát; az onlayeknél megmaradt a szoknya régi hibája; a hidaknak nincs `cementGap` kapujuk. Részletek: [docs/demos/phase-15.md](docs/demos/phase-15.md#known-limits).

**Nyitott, folyamatban lévő tételek:** certifikáció valós intraorális szkeneken (retrakciós-fonalas korona, kavitás, többpilléres híd), egy 2–3 fős technikus-béta, és többfelhasználós hitelesítés (bármilyen hosztolt backend előfeltétele).

## Nyelvi támogatás

UI-nyelvek: angol, magyar, német, spanyol. Sötét/világos téma CSS custom property-kkel. A fogszámozás az FDI-sémát követi (11–48).

## Licenc és hivatkozás

A DenCAD nyílt forráskódú, az [Apache License 2.0](LICENSE) alatt. Copyright 2026 Dul Zoltán.

Szabadon használható, módosítható és továbbadható, zárt forrású és kereskedelmi termékben is, és a vele tervezett restaurátumok is értékesíthetők. Cserébe:

- a [LICENSE](LICENSE) és a [NOTICE](NOTICE) fájlt meg kell tartani minden másolatban és származékos műben;
- a módosított fájlokat jelölni kell;
- a projektet **„DenCAD by Zoltán Dul”** néven, a repóra mutató hivatkozással kell feltüntetni. A szerző neve engedély nélkül nem használható egy termék ajánlására.

Publikációban a [CITATION.cff](CITATION.cff) alapján lehet hivatkozni (a GitHubon: „Cite this repository”).

A külső függőségek és licenceik a [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) fájlban vannak. A `test-fixtures/real-scans/` anonimizált klinikai szkenjei csak ennek a repónak a tesztadatai, rájuk az Apache-licenc nem terjed ki (lásd [NOTICE](NOTICE)).

## Közreműködés

Hibajelentést és pull requestet szívesen fogadunk, lásd [CONTRIBUTING.md](CONTRIBUTING.md). A hozzájárulások az Apache License 2.0 alatt kerülnek be.

## Jogi nyilatkozat

Ez a szoftver aktív fejlesztés alatt áll, és **nem minősített orvostechnikai eszköz** (sem az EU MDR 2017/745, sem az FDA, sem más hatóság szerint). Eredményei szintetikus fixture-ökön bizonyítottak, és néhány valódi szkenen mértek (lásd [a validáció állapotát](docs/TECHNICAL.md#9-validation-status-what-is-and-is-not-proven)).

„Ahogy van” alapon, mindenféle garancia nélkül adjuk közre (Apache License 2.0, 7–8. pont). Aki klinikai vagy gyártási célra használja, ő felel azért, hogy:

- erre a célra validálja;
- teljesítse az ebből fakadó szabályozási kötelezettségeket;
- minden kimenetet képzett fogászati szakember ellenőrizzen.
