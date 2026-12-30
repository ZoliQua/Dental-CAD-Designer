# 🦷 DenCAD - Dental CAD Designer

**Böngészőben futó fogászati CAD. Szájszkenek (STL/PLY) megnyitására, valamint koronák, inlayek, onlayek és hidak tervezésére készült.**

🇬🇧 *English description: [README.md](README.md)*

**Próbáld ki böngészőben:** <https://dental-cad.vercel.app> (csak tervezés: az esetek mentéséhez és a gyártási exporthoz [helyi telepítés](#első-lépések) kell)

**Licenc:** [Apache 2.0](LICENSE) · **Szerző:** Dul Zoltán · **Technikai dokumentáció (angol):** [docs/TECHNICAL.md](docs/TECHNICAL.md) · **Biztonság:** [SECURITY.md](SECURITY.md#magyar-összefoglaló) · **Hivatkozás:** [CITATION.cff](CITATION.cff)

> **A pontosság fontosabb a sebességnél.** Minden geometriai eredménynek klinikailag megbízhatónak kell lennie. Egy hosszú számítás folyamatjelzővel elfogadható. Egy észrevétlenül hibás margóvonal nem.

## Mire való, és ki ne használja még

A DenCAD a szerző saját munkájához és fogtechnikai laboroknak készül. A szkentől végigvisz a teljes tervezésen: margóvonal, behelyezési tengely, belső felület, anatómia, kontaktok, minőségellenőrzés (QC), végül a gyártáshoz szükséges fájl.

**Betegmunkára még nem alkalmas.**

- Még egyetlen vele tervezett koronát sem martak ki és próbáltak be. **Addig labor ne használja betegnél.** Lásd: [Marás előtt](#marás-előtt).
- Valódi *preparált* fogon nincs igazolva. Az eredményei mesterséges tesztmodelleken bizonyítottak, és néhány preparálatlan fogon mértük őket.
- Nem minősített orvostechnikai eszköz. Lásd: [Jogi nyilatkozat](#jogi-nyilatkozat).

Ma arra használható, hogy kipróbáld a munkamenetet, szkeneket nézz meg, mérj és javíts, vagy a programot teszteld és fejleszd.

## Mi működik ma

- **Szkenek.** STL- és PLY-fájlok importálása, 3D megjelenítés, igazítás, mérés, két felület összehasonlítása, keresztmetszet és kisebb hibák javítása. A javítást mindig neked kell jóváhagynod.
- **Koronák.** Mind a hét lépés, az előkészített csonktól a QC-ig. Mart koronánál kiválasztod a marót, és a program ott bővíti a belső felületet, ahová a maró nem fér be.
- **Inlayek és onlayek.** Belső felület, okkluzális felület, kontaktok, csücsökfedés és QC.
- **Hidak.** Az eset saját szkenjeiből: pillérek közös behelyezési tengellyel, hídtagok, összekötők és QC.
- **Anyagok.** Cirkónia és lítium-diszilikát (e.max). A legkisebb vastagság és az összekötők keresztmetszete a választott anyagból jön.
- **Export.** Bináris STL vagy PLY, mellé QC-dokumentum a nyilvántartáshoz. A helyi szerver még egyszer ellenőrzi pontosan azt a fájlt, amelyet megkapsz.
- **Esetek.** Mentés, visszavonás és újra, helyreállítás összeomlás után, és archívumfájl az eset továbbadásához.
- **Nyelvek.** Angol, magyar, német és spanyol. A fogszámozás FDI szerinti.

A fejlesztés története a [`PLAN.md`](PLAN.md) fájlban van (0–15. fázis), a mért eredmények és a nyitott kérdések a [`docs/demos/`](docs/demos/) mappában, a geometriai kernel (most 0.48.0) változásai a [`docs/CHANGELOG-kernel.md`](docs/CHANGELOG-kernel.md) fájlban. Ezek angol nyelvűek.

### Minőségellenőrzés

Minden tervnek át kell mennie egy sor ellenőrzésen, ezek a kapuk. Ha egy kapu elbukik, az export le van tiltva.

| Kapu | Mit ellenőriz | Hol |
|---|---|---|
| `watertight`, `manifold`, `selfIntersection` | a test zárt, egyetlen szabályos test, és nem metszi önmagát | mindenhol |
| `minWallThickness` | a fal elég vastag az anyaghoz. Koronánál a kész, megformázott koronán mér | mindenhol |
| `marginFit` | a belső felület a margóvonalon végződik | mindenhol |
| `seating` | a pótlás nem vág bele a preparációba | mindenhol |
| `cementGap` | a belső felület tartja a tervezett cementrést | korona |
| `toolAccess` | mennyi anyagot hagyna benn a maró | mart korona |
| `contact` | a kontaktok a szomszédokkal és az antagonistával | korona, inlay, onlay |
| `connectorCrossSection`, `ponticRelief` | az összekötő keresztmetszete; a hídtag távolsága az ínytől | híd |
| `seamDihedral` | sima átmenet a fog felé | inlay, onlay |
| `cuspCoverageThickness` | vastagság a fedett csücskök felett | onlay |

- Az első hármat soha nem lehet átlépni. A többinél a hibát tudomásul veheted. Ezt a program rögzíti, és a QC-dokumentumba is beírja. A fájl ezután exportálható, **pedig a kapu elbukott**.
- Ha egy kapu helyettesítő adaton mért, például mert a szomszéd fog nem volt kijelölve, mindig elbukik, amíg tudomásul nem veszed.
- A szerver a `contact`, a `connectorCrossSection` és a `ponticRelief` értékét nem tudja újraszámolni az exportált fájlból. A böngészőben mért értékeket használja, és ezt a QC-dokumentum is jelzi.

Hogy melyik kapu pontosan mit mér, és mi a határértéke: [technikai dokumentáció](docs/TECHNICAL.md#8-qc-gates) (angol).

## Marás előtt

**A mart korona gépen nem bizonyított.** Mielőtt marnál:

- A szerzőnek még próbakoronákat kell marnia, és ellenőriznie kell a felfekvésüket. Addig labor ne használja.
- Valódi *preparált* fog nem állt rendelkezésre. A valódi mérések egyetlen ív preparálatlan 11-es, 12-es és 21-es fogán készültek.
- A CAM-szoftver és ez a program közül csak az egyik kompenzálhat a maróra. Ha mindkettő megteszi, a belső felület kétszer bővül.
- A cirkónia 1,10–1,40-es nagyítási tartománya helykitöltő érték. Ellenőrizd a tömbjeid címkéjén.
- **A `contact` kapu nem látja a szabadkézi formázást és a vékony falak automatikus vastagítását.** Az előttük mért értékeket tartja meg, és a szerver sem tudja újraszámolni őket. A kontaktok közelében végzett minden változtatás után szemmel is ellenőrizd a kontaktokat.
- Néhány éles margósarkot, a margón túl kidomborodó preparációt és megdőlt hídpillért a program elutasít.
- Durva voxelfelbontásnál a `cementGap` kapu elbukhat. Hagyd a felbontást 20 µm-en.
- A preparálatlan fogak az 1,0 mm-es maróval nem teljesítik a `toolAccess` 25 µm-es határát.
- A `cementGap` és a `toolAccess` a margó 0,2 mm-es körzetében semmit sem mér.
- Az onlayeknél megmaradt egy régi hiba: a margó közelében a belső felület egyes részei a fogon belül vannak, legfeljebb 0,27 mm mélyen.
- Az onlayeknél a fedett csücsköket kijelölő sík még helyettesítő adat, nem a beteg fogából származik. Ezért a `cuspCoverageThickness` mindig elbukik, és csak tudomásul venni lehet. A csücskök feletti vastagságot ellenőrizd magad.
- A hidaknál nincs `cementGap` kapu, nincs `toolAccess` kapu, és nincs kompenzáció a maróra.

Részletek és számok: [docs/demos/phase-15.md](docs/demos/phase-15.md#known-limits) (angol).

Ami még hátravan: próbakoronák, valódi szkenek preparált fogakról (korona, kavitás, többpilléres híd), próba 2–3 technikussal, és több felhasználót kezelő bejelentkezés, mielőtt bármilyen szerver kikerülhetne a hálózatra.

## Egy korona lépésről lépésre

Előbb indítsd el a programot ([Első lépések](#első-lépések)), és nyisd meg a `http://localhost:5173` címet. A vastag betűs szavak a képernyő feliratai.

1. **Nyiss egy esetet.** Kattints az **Eset megnyitása…** gombra, írj be egy nevet, majd **Létrehozás**.
2. **Importáld a szkeneket.** Húzd a fájlokat a panelre, vagy kattints a **Fájlok tallózása…** gombra. Az STL nem tárol mértékegységet. A program csak akkor kérdez rá (**Mértékegység megerősítése**), ha a méret gyanús, ezért a **Határoló doboz (mm)** értékét mindig nézd meg. Ezután a **Hozzáadás a jelenethez mint** listában válassz szerepet: **Felső állcsont**, **Alsó állcsont**, **Csonk / munkamodell**, **Antagonista** vagy **Íny**.
3. **Válaszd ki az anyagot** az **Anyag** listában.
4. **Hozd létre a pótlást.** A **Pótlások** résznél válaszd a **Korona** típust, a fogat és a **Célszkennelés** mezőben a szkent, majd **Pótlás létrehozása**.
5. **Rajzold meg a margót.** A **Margóvonal** résznél kattints a **Margó szerkesztése** gombra. Használd az **Automatikus javaslat** vagy a **Kézi rajzolás** gombot, igazítsd kézzel a pontokat, majd **Margó megerősítése**. A javaslat csak kiindulás: nézd végig körben.
6. **Állítsd be a tengelyt.** A **Behelyezési tengely** résznél **Indítás**, majd **Tengely automatikus javaslata**. Az alámenős részeket az **Alávágási hőtérkép megjelenítése** mutatja. Végül **Tengely megerősítése**.
7. **Készítsd elő a csonkot.** A **Korona tervezés** résznél **Korona tervezés indítása**, majd az **1 · Előkészített csonk** lépésben **Csonk előkészítése**.
8. **Építsd meg a belső felületet.** A **2 · Belső felület (cementrés)** lépésben válaszd a **Marás** vagy a **Nem marás** lehetőséget. Marásnál válaszd ki a **Maró** mezőben a szerszámot, írd be a **Nagyítási tényező** értékét a tömb címkéjéről, ha az anyag kéri, majd **Legyen ez a maró**. Ezután **Belső felület építése**. Valódi szkenen ez percekig tart.
9. **Jelöld ki a szomszédokat.** A **Szomszédok az eset szkenjeiből** résznél mindkét oldalon kattints a **Kijelölés az ívszkenen** gombra, majd a szomszéd fog közepére. A szemközti állcsonthoz jelöld be **A szemközti ívszken használata antagonistaként** lehetőséget.
10. **Formáld meg a koronát.** **Automatikus elhelyezés** (3. lépés), **Morfing futtatása** (4. lépés), **Héj építése** (5. lépés). A **6 · Szabadkézi formázás** nem kötelező.
11. **Ellenőrizd.** A **7 · Minőségellenőrzés** lépésben **QC kapuk futtatása**, és olvass el minden elbukott kaput. Ha változtatsz a koronán, futtasd újra.
12. **Exportálj.** Az **Export és gyártási átadás** résznél válaszd ki a **Fájlformátum** értékét, majd **Export és szerveroldali ellenőrzés**. Ezután **Kiadott fájl letöltése** és **Nyomonkövethetőségi dokumentum megtekintése (HTML)**.

**Tipp:** a belső felületet (8. lépés) *a szomszédok kijelölése* (9. lépés) *előtt* építsd meg. Egy valódi fogon ez akár háromszor gyorsabb volt, ugyanazzal az eredménnyel. Esetenként egyetlen mérés készült, az ok nem ismert.

Az inlay, az onlay és a híd ugyanígy indul, utána saját panelje van: **Inlay / onlay tervezés** és **Híd tervezése**. Hídnál minden pillér margóját és egy közös tengelyt kell megerősíteni. A hídpanel **Demó mód** gombja egy mintahidat mutat, nem a te esetedet, és azt soha nem lehet exportálni.

## Első lépések

Ezek kellenek hozzá:

- Node.js **23.6 vagy újabb**
- [Git LFS](https://git-lfs.com/). A `test-fixtures/` szkenjei ezzel vannak tárolva. Klónozás előtt futtasd egyszer a `git lfs install` parancsot, vagy utána a `git lfs pull` parancsot.

```bash
git clone https://github.com/ZoliQua/Dental-CAD-Designer.git
cd Dental-CAD-Designer
npm install
npm run dev
```

Ezután nyisd meg a `http://localhost:5173` címet. Az első indítás magától létrehozza az `apps/server/.env` beállításfájlt és az adatbázist.

Az esetek és a szkenek a saját gépeden maradnak, az `apps/server/prisma/dev.db` adatbázisban és az `apps/server/data/` mappában. A nem mentett módosításokat tartalmazó esetről a böngésző is őriz egy másolatot, az eset nevével, de a szkenek nélkül. Ezek közül semmi sincs titkosítva, és biztonsági mentés sem készül róluk. Mielőtt betegadattal dolgoznál, olvasd el a [SECURITY.md](SECURITY.md#magyar-összefoglaló) fájlt.

## Telepítés webre, szerver nélkül

A böngészős rész szerver nélkül is kitehető egy statikus tárhelyre. Vercelhez a repó tartalmazza az [`apps/client/vercel.json`](apps/client/vercel.json) fájlt; a projekt **Root Directory** beállítása legyen `apps/client`.

Ha a `GET /api/health` kérésre nem válaszol szerver, a program ezt egy sávban jelzi, és szerver nélküli módban működik:

- **Működik a böngészőben:** import, megjelenítés, mérés, javítás és a pótlások tervezése. A program nem tölti fel a szkeneket.
- **Nem működik:** esetek megnyitása és mentése, esetarchívum és gyártási export. Fájlt a program csak a szerver ellenőrzése után ad ki. A fogkönyvtár is a szerveren van, ezért helyette egy egyszerű, beépített fogforma jelenik meg.
- **Semmi nem mentődik.** Az oldal bezárásával a munka elvész.

**Magát a szervert soha ne tedd ki az internetre.** Egy gépre és egy felhasználónak készült, a hozzáférési tokent minden programnak odaadja, amely eléri, és betegek szkenjeit tárolja ([ADR-020](docs/adr/020-local-single-user-auth.md), [SECURITY.md](SECURITY.md#magyar-összefoglaló)).

## Fejlesztőknek

### Parancsok

```bash
npm run dev               # kliens és szerver (Vite: 5173, API: 4100)
npm run build             # a kliens éles buildje
npm test                  # az összes Vitest-projekt
npm run test:kernel       # csak a kernel, a leggyorsabb kör geometriai munkához
npm run test:golden       # golden fájlok és naplóvisszajátszás (Git LFS kell hozzá)
npm run test:real-scan    # koronatervezés a valódi szkeneken (percek)
npm run test:fuzz         # az STL/PLY-beolvasó fuzz tesztje
npm run test:e2e          # Playwright, a valódi felületen át (Chromium)
npm run lint && npm run typecheck
```

Ha egy golden teszt „Git LFS pointer file” hibát jelez, futtasd a `git lfs pull` parancsot. Az e2e tesztek maguk indítják az `npm run dev` parancsot, hacsak az 5173-as porton nem válaszol már egy szerver. A `DQCAD_E2E_PORT` másik kliensportot ad meg.

### Architektúra

```
React felület (panelek, nyelvek, téma)             apps/client/src/ui
        │  zustand pillanatképek
Engine (imperatív TypeScript, Three.js)            apps/client/src/engine
        │  Comlink, átadható pufferek
Web Workerek                                       packages/kernel-workers
   ├─ kernel        Float64 geometria, tiszta TypeScript
   ├─ manifold-3d   boole-műveletek (WASM), a kernelen keresztül
   └─ io            STL/PLY olvasás és írás
        │  REST
Helyi szerver (Fastify, Prisma, SQLite)            apps/server
   esetek, fájlok, fogkönyvtár, az exportok újraellenőrzése ugyanazzal a kernellel
```

| Útvonal | Tartalom |
|---|---|
| `apps/client/` | React felület és engine. A Three.js csak itt használható |
| `apps/server/` | Helyi API, tárolás és az exportok újraellenőrzése |
| `packages/kernel/` | Geometriai mag: nincs benne DOM és Three.js |
| `packages/kernel-workers/` | Worker belépési pontok böngészőhöz és Node-hoz |
| `packages/io/` | STL/PLY olvasók és írók |
| `packages/cad-pipeline/` | A pótlások lépései és a QC-kapuk |
| `packages/clinical-profiles/` | Anyagok és marók (JSON, verziózva, ellenőrzőösszeggel) |
| `packages/tooth-library/` | Foganatómia, a projekt saját kódja állítja elő |
| `packages/traceability/` | A QC-dokumentum (JSON-séma és HTML) |
| `packages/shared-types/` | Esetdokumentum, műveletek, QC-jelentés |
| `test/`, `e2e/`, `test-fixtures/` | Golden tesztek, böngészős tesztek, tesztadatok |

### Alapelvek

- **Float64 a kernelben.** Float32 csak a megjelenített másolatokban és az exportált STL-ben van, amelynek a kerekítési hibáját a program megméri.
- **Determinisztikus.** Azonos bemenet, paraméterek és kernelverzió bitre azonos eredményt ad.
- **Naplózott.** Minden geometriát módosító művelet bekerül a naplóba, a paramétereivel és a hash-eivel. A CI rögzített naplókat játszik vissza, és összeveti a hash-eket.
- **A QC-kapuk letiltják az exportot,** és a szerver újra ellenőrzi pontosan az exportált bájtokat. Ha a kliens és a szerver eltér, az hiba, nem figyelmeztetés.
- **A hibakorlátok dokumentáltak.** Az a kapu, amelynek nincs érvényes mérése, elbukik.
- **Nincs csendes módosítás.** A mértékegység átváltását és a javítást neked kell jóváhagynod, és bekerül a naplóba.

Bővebben, angolul: [technikai dokumentáció](docs/TECHNICAL.md), [architekturális döntések](docs/adr/), [`CLAUDE.md`](CLAUDE.md) (mérnöki szabályok).

## Biztonság

A sebezhetőséget privát módon jelentsd, és soha ne csatolj betegtől származó szkent. Hogy ezt hogyan teheted meg, és mitől véd vagy nem véd a helyi szerver: [SECURITY.md](SECURITY.md#magyar-összefoglaló).

## Közreműködés

Hibajelentést és pull requestet szívesen fogadunk, lásd [CONTRIBUTING.md](CONTRIBUTING.md). A hozzájárulások az Apache License 2.0 alatt kerülnek be.

## Licenc és hivatkozás

A DenCAD nyílt forráskódú, az [Apache License 2.0](LICENSE) alatt. Copyright 2026 Dul Zoltán.

Szabadon használható, módosítható és továbbadható, zárt forrású és kereskedelmi termékben is, és a vele tervezett restaurátumok is értékesíthetők. Cserébe:

- a [LICENSE](LICENSE) és a [NOTICE](NOTICE) fájlt meg kell tartani minden másolatban és származékos műben;
- a módosított fájlokat jelölni kell;
- a projektet **„DenCAD by Zoltán Dul”** néven, a repóra mutató hivatkozással kell feltüntetni. A szerző neve engedély nélkül nem használható egy termék ajánlására.

Publikációban a [CITATION.cff](CITATION.cff) alapján lehet hivatkozni (a GitHubon: „Cite this repository”).

A külső függőségek és licenceik a [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) fájlban vannak. A `test-fixtures/real-scans/` anonimizált klinikai szkenjei csak ennek a repónak a tesztadatai, rájuk az Apache-licenc nem terjed ki (lásd [NOTICE](NOTICE)).

A DenCAD a DQ ökoszisztéma része, a React-Odontogram-Modul és a React-Dental-CBCT-Viewer mellett. Önállóan fut.

## Jogi nyilatkozat

Ez a szoftver aktív fejlesztés alatt áll, és **nem minősített orvostechnikai eszköz** (sem az EU MDR 2017/745, sem az FDA, sem más hatóság szerint). Eredményei szintetikus fixture-ökön bizonyítottak, és néhány valódi szkenen mértük őket (lásd [a validáció állapotát](docs/TECHNICAL.md#9-validation-status-what-is-and-is-not-proven)).

„Ahogy van” alapon, mindenféle garancia nélkül adjuk közre (Apache License 2.0, 7–8. pont). Aki klinikai vagy gyártási célra használja, ő felel azért, hogy:

- erre a célra validálja;
- teljesítse az ebből fakadó szabályozási kötelezettségeket;
- minden kimenetet képzett fogászati szakember ellenőrizzen.
