# Importador de tests CSV i ZIP a Clickedu

**Autor:** Bernat Cortina Simon  
**Llicència Cafè-ware:** d'ús lliure; però si t'estalvia feina s'ha de donar les gràcies i convidar l'autor a un cafè ☕.

**Descripció:** Userscript per a **Violentmonkey** que afegeix un panell d'importació i exportació massiva de preguntes (des de fitxers **CSV/TSV** o paquets **ZIP** amb imatges), opcions d'aleatorietat i càlcul automàtic de ponderació sobre 10 directament al formulari de **Tests autoavaluatius** de Clickedu.

---

## Instal·lació ràpida (en 3 passos)

### Pas 1: Instal·la i activa l'extensió Violentmonkey

> **Atenció al perfil del navegador (Chrome, Edge, Brave):** Les extensions i els scripts queden vinculats **únicament al perfil** on s'instal·len. Abans de començar, assegura't d'obrir el navegador **amb el perfil de treball o del centre** que utilitzes habitualment per entrar a Clickedu.

Instal·la l'extensió gratuïta **Violentmonkey** al teu navegador:

* **Google Chrome, Brave o Chromium:** [Violentmonkey a Chrome Web Store](https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag) → **Afegeix a Chrome** i confirma amb **Afegeix l'extensió**.
* **Mozilla Firefox:** [Violentmonkey a Firefox Add-ons](https://addons.mozilla.org/ca/firefox/addon/violentmonkey/) → **Afegeix al Firefox** i confirma amb **Afegeix**.
* **Microsoft Edge:** [Violentmonkey a Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/violentmonkey/eeagobfjdenkkddmbclomhiblgggliao) → **Obtén** i confirma amb **Afegeix l'extensió**.

#### Important en Chrome i Edge (permís d'execució):
1. Fes clic a la icona de la **peça de trencaclosques** (a dalt a la dreta del navegador) i prem la **xinxeta** al costat de Violentmonkey perquè la icona del mico quedi sempre visible.
2. Fes clic dret sobre la icona del mico → **Gestiona l'extensió** (o ves a `chrome://extensions` / `edge://extensions`) i activa l'interruptor **Permet els scripts d'usuari** (*Allow User Scripts*) o el **Mode de desenvolupador** a dalt a la dreta.

---

### Pas 2: Instal·la l'script amb un clic

Amb Violentmonkey ja instal·lat al perfil de treball, fes clic al següent enllaç directe:

👉 [**Instal·lar Importador de tests CSV a Clickedu**](https://raw.githubusercontent.com/bernatcortina/importador-tests-csv-clickedu/main/importador-tests-csv-clickedu.user.js)

1. S'obrirà automàticament una pestanya de Violentmonkey amb la fitxa de l'script.
2. Prem el botó **Confirma la instal·lació** (a dalt a l'esquerra) i tanca la pestanya.

*(Un cop instal·lat, Violentmonkey actualitzarà l'script automàticament cada vegada que es publiqui una versió nova en aquest repositori).*

---

### Pas 3: Comprova que funciona a Clickedu

1. Entra a **Clickedu**, ves a qualsevol assignatura → **Eines educatives** → edita les preguntes d'un **Test autoavaluatiu**.
2. Just a sobre del formulari de preguntes hi apareixerà el requadre **Importador de preguntes des de CSV o ZIP** (si ja tenies la pestanya oberta, recarrega la pàgina prement `F5`).

---

## Funcionalitats principals

* **Importació massiva des de CSV, TSV o ZIP:**
  * Detecció automàtica de codificació (**UTF-8** i **ISO-8859-15** / Excel clàssic) i de separador (`;`, `,` o tabulacions).
  * Suport per a preguntes **Simple** (resposta única), **Múltiple** (vàries correctes) i **Sí/No**.
  * Adjunció automàtica d'imatges o PDFs indicats a la columna `Imatge`, tant pujant un únic paquet **`.zip`** (amb el CSV i els fitxers junts, fins i tot dins de subcarpetes) com seleccionant fitxers solts de manera acumulativa.
* **Opcions del test:**
  * Configuració ràpida de **Preguntes aleatòries**, **Respostes aleatòries** i **Mostrar només una part de les preguntes** (banc de preguntes amb límit per alumne).
* **Ponderació automàtica sobre 10:**
  * Calcula el valor exacte per pregunta a Clickedu (`valor × 10 / preguntes_alumne`) per a **Correcta**, **En blanc** i **Error** (en negatiu si resta, ex. `-0.25`) i l'aplica automàticament en prémer **Guardar**.
* **Exportació i plantilla:**
  * Permet descarregar una plantilla CSV d'exemple o exportar en 1 clic el test actual de Clickedu a CSV.
* **Avís visual de canvis pendents:**
  * El botó **Guardar** es ressalta en groc amb animació quan hi ha canvis sense desar.

---

## Format del fitxer CSV

Pots descarregar la plantilla directament des del botó **Descarregar plantilla CSV** del panell dins Clickedu. L'estructura de columnes és:

```text
ID;Enunciat;Tipus;Opció A;Opció B;Opció C;Opció D;Correctes;Imatge
1;Què significa CCO en un correu electrònic?;Simple;Còpia oculta;Còpia ordinària;Correu oficial;Cap de les anteriors;A;
2;Quins dels següents són navegadors web?;Múltiple;Firefox;LibreOffice Writer;Chromium;GIMP;A,C;
3;Segons la imatge, és clar el missatge?;Si/No;Sí;No;;;A;campusNadal.png
```

* **`Tipus`:** `Simple`, `Múltiple` o `Si/No` (si s'omet, es dedueix automàticament segons si hi ha una o més respostes correctes).
* **`Opció A` .. `Opció Z`:** Admet tantes opcions com calgui (s'ometen automàticament les columnes buides).
* **`Correctes`:** Lletra o lletres separades per comes (`A` o `A,C`). En preguntes `Si/No` accepta `A`/`B` o `Sí`/`No`.
* **`Imatge`:** Opcional. Nom exacte del fitxer d'imatge o PDF (ex. `campusNadal.png`) inclòs dins del `.zip` o adjuntat al selector de fitxers.

---

## Resolució de problemes freqüents

* **L'script no apareix a Clickedu o veus codi escrit:** Comprova que ets al **mateix perfil del navegador** on has instal·lat Violentmonkey i que tens activat **Permet els scripts d'usuari** (*Pas 1*), i recarrega la pestanya (`F5`). També pots obrir [`importador-tests-csv-clickedu.user.js`](https://github.com/bernatcortina/importador-tests-csv-clickedu/blob/main/importador-tests-csv-clickedu.user.js) aquí a GitHub i prémer el botó **Raw** (a dalt a la dreta).
* **Instal·lació manual alternativa:** Prem la icona del mico → **`+`** (Nou script), esborra el text per defecte, enganxa-hi el codi de [`importador-tests-csv-clickedu.user.js`](https://github.com/bernatcortina/importador-tests-csv-clickedu/blob/main/importador-tests-csv-clickedu.user.js) i prem **Desa** (`Ctrl + S`).
