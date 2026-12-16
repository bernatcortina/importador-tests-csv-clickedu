# Importador de tests CSV a Clickedu

Userscript per a **Violentmonkey** que afegeix un panell d'importació i exportació massiva de preguntes (des de fitxers **CSV/TSV** o paquets **ZIP** amb imatges), gestió d'aleatorietat i càlcul automàtic de ponderació sobre 10 directament al formulari de tests autoavaluatius de **Clickedu**.

---

## Funcionalitats principals

* **Importació massiva des de CSV, TSV o ZIP:**
  * Detecció automàtica de codificació (**UTF-8** i **ISO-8859-15** / Excel clàssic) i de separador (`;`, `,` o tabulador).
  * Suport per a preguntes **Simple** (resposta única), **Múltiple** (vàries correctes) i **Sí/No**.
  * Vinculació d'imatges o PDFs adjunts a cada pregunta tant pujant un únic paquet **`.zip`** (amb el CSV i els fitxers junts, fins i tot dins de subcarpetes) com seleccionant fitxers solts de manera acumulativa.
* **Opcions del test:**
  * Configuració ràpida de **Preguntes aleatòries**, **Respostes aleatòries** i **Mostrar només una part de les preguntes** (banc de preguntes amb límit per alumne).
* **Ponderació automàtica sobre 10:**
  * Introdueix la nota de **Correcta**, **En blanc** i **Error** (en negatiu si resta, ex. `-0.25`) pensant en un examen sobre 10: l'script escala el pes real per pregunta segons el nombre de preguntes que farà cada alumne i l'aplica automàticament en prémer **Guardar**.
* **Exportació i còpia de seguretat:**
  * Descarrega una plantilla CSV d'exemple o exporta en 1 clic el test actual de Clickedu a CSV.
* **Avís visual de canvis pendents:**
  * El botó **Guardar** es ressalta en groc amb animació quan hi ha canvis sense desar.

---

## Instal·lació ràpida (en 2 passos)

### Pas 1: Instal·lar l'extensió Violentmonkey
Instal·la l'extensió gratuïta **Violentmonkey** al teu navegador habitual:

* **Google Chrome, Brave o Chromium:** [Violentmonkey a Chrome Web Store](https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag)
* **Mozilla Firefox:** [Violentmonkey a Firefox Add-ons](https://addons.mozilla.org/ca/firefox/addon/violentmonkey/)
* **Microsoft Edge:** [Violentmonkey a Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/violentmonkey/eeagobfjdenkkddmbclomhiblgggliao)

> **Consell:** Fes clic a la icona de la peça de trencaclosques (Extensions, a dalt a la dreta del navegador) i prem la **xinxeta** al costat de Violentmonkey perquè la icona del mico quedi sempre visible.

### Pas 2: Instal·lar l'script amb 1 clic
Amb Violentmonkey ja instal·lat, fes clic al següent enllaç directe:

👉 **[Instal·lar Importador de tests CSV a Clickedu](https://raw.githubusercontent.com/bernatcortina/importador-tests-csv-clickedu/main/importador-tests-csv-clickedu.user.js)**

1. Violentmonkey obrirà automàticament la finestra d'instal·lació de l'script.
2. Prem **Confirma la instal·lació** (a dalt a l'esquerra).
3. Entra a Clickedu (o recarrega la pàgina amb `F5` si ja la tenies oberta) dins l'edició de preguntes d'un test autoavaluatiu.

*Gràcies a les capçaleres `@updateURL` i `@downloadURL`, Violentmonkey actualitzarà l'script automàticament cada vegada que es publiqui una versió nova en aquest repositori.*

---

## Format del fitxer CSV

Pots descarregar la plantilla directament des del botó **Descarregar plantilla CSV** del panell dins Clickedu. L'estructura de columnes és:

```csv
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

## Resolució de problemes

* **En clicar l'enllaç d'instal·lació es veu codi en text pla:** Assegura't d'haver instal·lat i activat l'extensió **Violentmonkey** abans de clicar l'enllaç.
* **En Chrome o Edge l'script no s'executa a Clickedu:** Obre `chrome://extensions` (o `edge://extensions`), activa el **Mode de desenvolupador** (a dalt a la dreta) i torna a carregar la pàgina de Clickedu (`F5`).

---

## Autor i llicència

* **Autor:** Bernat Cortina Simon
* **Llicència:** *Llicència Cafè-ware* — d'ús lliure; si t'estalvia feina, s'ha de donar les gràcies i convidar l'autor a un cafè ☕.