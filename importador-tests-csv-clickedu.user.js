// ==UserScript==
// @name         Importador de tests CSV a Clickedu
// @author       Bernat Cortina Simon
// @license      Llicència Cafè-ware: d'ús lliure, però si t'estalvia feina s'ha de donar les gràcies i convidar l'autor a un cafè ☕
// @namespace    https://github.com/bernatcortina/importador-tests-csv-clickedu
// @version      0.9.9.1
// @description  Importa i exporta massivament preguntes (des de CSV o paquet ZIP amb CSV + imatges, incloent Sí/No) al formulari de tests autoavaluatius de Clickedu i configura la ponderació sobre 10.
// @match        https://*.clickedu.eu/assignatures/eines_educatives.php*
// @updateURL    https://raw.githubusercontent.com/bernatcortina/importador-tests-csv-clickedu/main/importador-tests-csv-clickedu.user.js
// @downloadURL  https://raw.githubusercontent.com/bernatcortina/importador-tests-csv-clickedu/main/importador-tests-csv-clickedu.user.js
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  const FORM_SELECTOR = '#formlespreguntes';
  const WEIGHT_FORM_SELECTOR = '#form_preguntes';
  const PANEL_ID = 'ce-csv-importer-panel';
  const STYLE_ID = 'ce-csv-importer-styles';
  const WEIGHT_STORAGE_PREFIX = 'ce_pending_weighting_';

  const SAMPLE_CSV = [
    'ID;Enunciat;Tipus;Opció A;Opció B;Opció C;Opció D;Correctes;Imatge',
    '1;Què significa CCO en un correu electrònic?;Simple;Còpia oculta;Còpia ordinària;Correu oficial;Cap de les anteriors;A;',
    '2;Quins dels següents són navegadors web?;Múltiple;Firefox;LibreOffice Writer;Chromium;GIMP;A,C;',
    '3;Segons la imatge, és clar el missatge?;Si/No;Sí;No;;;A;campusNadal.png'
  ].join('\n');

  function injectDirtySaveStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      @keyframes ce-save-pulse {
        0%, 100% {
          box-shadow: 0 0 0 0 rgba(255, 193, 7, 0.85), 0 3px 10px rgba(0, 0, 0, 0.25);
          transform: scale(1);
        }
        50% {
          box-shadow: 0 0 0 12px rgba(255, 193, 7, 0), 0 6px 16px rgba(230, 81, 0, 0.35);
          transform: scale(1.12);
        }
      }
      .ce-save-dirty {
        background: #ffd600 !important;
        background-image: linear-gradient(180deg, #ffea00 0%, #ffb300 100%) !important;
        border: 2px solid #e65100 !important;
        color: #1a1a1a !important;
        text-shadow: none !important;
        font-weight: 800 !important;
        letter-spacing: 0.2px !important;
        animation: ce-save-pulse 1.2s infinite ease-in-out !important;
      }
    `;
    document.head.appendChild(style);
  }

  /**
   * Llegeix un ArrayBuffer com a text UTF-8 i fa fallback a ISO-8859-15 si detecta caràcters corruptes.
   */
  function decodeCsvBuffer(buffer) {
    const utf8Text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    if (!utf8Text.includes('\uFFFD')) {
      return utf8Text.replace(/^\uFEFF/, '');
    }
    return new TextDecoder('iso-8859-15').decode(buffer).replace(/^\uFEFF/, '');
  }

  /**
   * Llegeix un fitxer CSV en UTF-8 i fa fallback a ISO-8859-15.
   */
  async function readCsvFileText(file) {
    const buffer = await file.arrayBuffer();
    return decodeCsvBuffer(buffer);
  }

  function guessImageMimeType(filename) {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const map = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      svg: 'image/svg+xml',
      bmp: 'image/bmp',
      pdf: 'application/pdf'
    };
    return map[ext] || 'application/octet-stream';
  }

  function isSupportedAttachmentName(filename) {
    return /\.(?:png|jpe?g|gif|webp|svg|bmp|pdf)$/i.test(filename);
  }

  /**
   * Descomprimeix un fitxer ZIP nativament al navegador (mètodes Store 0 i Deflate 8).
   */
  async function extractZipPackage(zipFile) {
    const buffer = await zipFile.arrayBuffer();
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    let eocdOffset = -1;
    const minOffset = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) {
      throw new Error("El fitxer ZIP no és vàlid o està malmès.");
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const centralDirOffset = view.getUint32(eocdOffset + 16, true);

    let ptr = centralDirOffset;
    let csvEntry = null;
    const imageFiles = [];

    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) {
        throw new Error('Estructura interna del ZIP no reconeguda.');
      }

      const flags = view.getUint16(ptr + 8, true);
      const method = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const fileNameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const rawNameBytes = bytes.slice(ptr + 46, ptr + 46 + fileNameLen);
      const utf8Flag = (flags & 0x0800) !== 0;
      const fullPath = new TextDecoder(utf8Flag ? 'utf-8' : 'iso-8859-15').decode(rawNameBytes);

      ptr += 46 + fileNameLen + extraLen + commentLen;

      if (fullPath.endsWith('/')) continue;
      const baseName = fullPath.split(/[\\/]/).pop().trim();
      if (!baseName || baseName.startsWith('.') || fullPath.includes('__MACOSX/')) continue;

      const isCsv = /\.(?:csv|tsv)$/i.test(baseName);
      const isImg = isSupportedAttachmentName(baseName);
      if (!isCsv && !isImg) continue;

      if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
        throw new Error(`Capçalera local malmesa per a "${baseName}".`);
      }
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressedSlice = bytes.slice(dataStart, dataStart + compressedSize);

      let uncompressedBuffer;
      if (method === 0) {
        uncompressedBuffer = compressedSlice.buffer.slice(
          compressedSlice.byteOffset,
          compressedSlice.byteOffset + compressedSlice.byteLength
        );
      } else if (method === 8) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('El teu navegador no suporta DecompressionStream per obrir fitxers ZIP.');
        }
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(compressedSlice);
        writer.close();
        uncompressedBuffer = await new Response(ds.readable).arrayBuffer();
      } else {
        throw new Error(`Mètode de compressió ZIP (${method}) no suportat per a "${baseName}".`);
      }

      if (isCsv && !csvEntry) {
        csvEntry = {
          name: baseName,
          text: decodeCsvBuffer(uncompressedBuffer)
        };
      } else if (isImg) {
        const fileObj = new File([uncompressedBuffer], baseName, {
          type: guessImageMimeType(baseName)
        });
        imageFiles.push(fileObj);
      }
    }

    if (!csvEntry) {
      throw new Error('No s’ha trobat cap fitxer .csv o .tsv dins del ZIP.');
    }

    return {
      csvName: csvEntry.name,
      csvText: csvEntry.text,
      imageFiles
    };
  }

  /**
   * Detecta automàticament el delimitador principal (';', ',' o '\t') a la primera línia.
   */
  function detectDelimiter(text) {
    const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    const candidates = ['\t', ';', ','];
    let best = ',';
    let bestCount = -1;

    for (const sep of candidates) {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < firstLine.length; i++) {
        const ch = firstLine[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === sep && !inQuotes) {
          count++;
        }
      }
      if (count > bestCount) {
        bestCount = count;
        best = sep;
      }
    }
    return best;
  }

  /**
   * Parser RFC-4180 que suporta cometes dobles, salts de línia dins de cel·les i separador variable.
   */
  function parseCsvRows(text, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }

    return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  }

  function normalizeHeader(value) {
    return value
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  /**
   * Resol les columnes tant del format complet (ID;Enunciat;Tipus;Opció A..D;Correctes;Imatge)
   * com del format simplificat (Pregunta;Resposta A..D;Correcta).
   */
  function mapColumns(headerRow) {
    const norm = headerRow.map(normalizeHeader);
    const findIndex = (patterns) =>
      norm.findIndex((h) => patterns.some((p) => (p instanceof RegExp ? p.test(h) : h === p)));

    const statementIdx = findIndex(['enunciat', 'pregunta', 'statement', 'question']);
    const typeIdx = findIndex(['tipus', 'tipo', 'type']);
    const correctIdx = findIndex(['correctes', 'correcta', 'correcte', 'correct']);
    const imageIdx = findIndex(['imatge', 'imatges', 'imagen', 'image', 'fitxer', 'archivo', 'file']);

    const optionCols = [];
    norm.forEach((h, idx) => {
      const match = h.match(/^(?:opcio|opcion|option|resposta|respuesta)\s+([a-z])$/);
      if (match) {
        optionCols.push({ letter: match[1].toUpperCase(), index: idx });
      }
    });

    if (statementIdx === -1 || correctIdx === -1 || (optionCols.length === 0 && typeIdx === -1)) {
      throw new Error(
        'Capçalera CSV no reconeguda. Calen com a mínim: Enunciat (o Pregunta), Opció A..D (o Resposta A..D) i Correctes (o Correcta).'
      );
    }

    return { statementIdx, typeIdx, correctIdx, imageIdx, optionCols };
  }

  function parseQuestionType(rawType, correctTokens) {
    const t = normalizeHeader(rawType || '');
    const compact = t.replace(/[\s/_-]+/g, '');
    if (t === '3' || compact === 'sino' || compact === 'yesno') return 3;
    if (t === '2' || t.includes('multip')) return 2;
    if (t === '1' || t.includes('simpl') || t.includes('unic')) return 1;
    return correctTokens.length > 1 ? 2 : 1;
  }

  function parseCorrectTokens(rawCorrect) {
    return String(rawCorrect || '')
      .split(/[,;|\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
  }

  function extractBasename(rawPath) {
    const cleaned = String(rawPath || '').trim();
    if (!cleaned) return '';
    return cleaned.split(/[\\/]/).pop().trim();
  }

  /**
   * Converteix les files CSV en una llista validada de preguntes llesta per importar.
   */
  function buildQuestionsFromCsv(text) {
    const delimiter = detectDelimiter(text);
    const rows = parseCsvRows(text, delimiter);
    if (rows.length < 2) {
      throw new Error('El fitxer CSV ha de contenir una capçalera i com a mínim una pregunta.');
    }

    const cols = mapColumns(rows[0]);
    const warnings = [];
    const questions = [];

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const lineNum = r + 1;
      const statement = (row[cols.statementIdx] || '').trim();
      if (!statement) {
        warnings.push(`Fila ${lineNum}: enunciat buit, s'omet.`);
        continue;
      }

      const rawTokens = parseCorrectTokens(row[cols.correctIdx]);
      const type = parseQuestionType(cols.typeIdx !== -1 ? row[cols.typeIdx] : '', rawTokens);
      const imageName = cols.imageIdx !== -1 ? extractBasename(row[cols.imageIdx]) : '';

      const options = [];
      const letterToOptionPos = new Map();
      for (const optCol of cols.optionCols) {
        const optText = (row[optCol.index] || '').trim();
        if (optText !== '') {
          letterToOptionPos.set(optCol.letter, options.length);
          options.push({ letter: optCol.letter, text: optText });
        }
      }

      if (type !== 3 && options.length < 2) {
        warnings.push(`Fila ${lineNum}: té menys de 2 opcions amb text.`);
      }

      const correctPositions = [];
      for (const tok of rawTokens) {
        const normTok = normalizeHeader(tok);
        if (type === 3 && (normTok === 'si' || normTok === 'yes' || tok === 'A' || tok === '1')) {
          correctPositions.push(0);
        } else if (type === 3 && (normTok === 'no' || tok === 'B' || tok === '2')) {
          correctPositions.push(1);
        } else if (letterToOptionPos.has(tok)) {
          correctPositions.push(letterToOptionPos.get(tok));
        } else if (/^\d+$/.test(tok)) {
          const numIdx = parseInt(tok, 10) - 1;
          const maxLen = type === 3 ? 2 : options.length;
          if (numIdx >= 0 && numIdx < maxLen) {
            correctPositions.push(numIdx);
          } else {
            warnings.push(`Fila ${lineNum}: resposta correcta "${tok}" fora de rang.`);
          }
        } else {
          warnings.push(`Fila ${lineNum}: resposta correcta "${tok}" no correspon a cap opció omplerta.`);
        }
      }

      if (correctPositions.length === 0) {
        warnings.push(`Fila ${lineNum}: no s'ha trobat cap resposta correcta vàlida.`);
      }
      if ((type === 1 || type === 3) && correctPositions.length > 1) {
        warnings.push(
          `Fila ${lineNum}: marcada com a ${type === 3 ? 'Sí/No' : 'Simple'} però té ${correctPositions.length} correctes; s'aplicarà només la primera.`
        );
      }

      questions.push({
        statement,
        type,
        options,
        imageName,
        correctPositions: type === 1 || type === 3 ? correctPositions.slice(0, 1) : [...new Set(correctPositions)]
      });
    }

    if (questions.length === 0) {
      throw new Error('No s’ha trobat cap pregunta vàlida al CSV.');
    }

    return { delimiter, questions, warnings };
  }

  /**
   * Sincronitza una casella personalitzada de Clickedu (.clickedu_checkbox_img).
   */
  function setClickeduCheckbox($, selector, desiredState) {
    const $cb = $(selector);
    if (!$cb.length) return;
    if ($cb.is(':checked') !== Boolean(desiredState)) {
      const $img = $cb.siblings('.clickedu_checkbox_img');
      if ($img.length) {
        $img.trigger('click');
      } else {
        $cb.prop('checked', Boolean(desiredState)).trigger('change');
      }
    }
  }

  /**
   * Assigna un objecte File a un <input type="file"> mitjançant DataTransfer.
   */
  function assignFileToInput(fileInput, fileObj) {
    if (!fileInput || !fileObj) return false;
    try {
      const dt = new DataTransfer();
      dt.items.add(fileObj);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Genera N blocs de pregunta cridant l'endpoint AJAX natiu de Clickedu (sense popups confirm()).
   */
  async function ajaxSetQuestionCount($, idEina, count) {
    const response = await $.ajax({
      cache: false,
      type: 'POST',
      url: 'eines_educatives.php',
      data: `m=ajax_preguntes&num_preguntes=${encodeURIComponent(count)}&id_eina=${encodeURIComponent(idEina)}`
    });

    const parts = String(response).split('@@@');
    $('#llistaPreguntes').html(parts[0] || '');
    $('#contingut_preguntes').html(parts[1] || '');
    $('#num_preguntes_text').val(String(count));
    $('#num_preguntes_ocult').val(String(count));
    $('#num_preguntes').val(String(count));
  }

  /**
   * Canvia el tipus d'una pregunta i espera la resposta AJAX abans de continuar.
   */
  async function ajaxSetQuestionType($, idEina, index, typeInt) {
    $('#tipus_pregunta_' + index).val(String(typeInt));
    const html = await $.ajax({
      cache: false,
      type: 'POST',
      url: 'eines_educatives.php',
      data: `m=ajax_canviar_tipus_pregunta&num_pregunta=${encodeURIComponent(index)}&id_eina=${encodeURIComponent(idEina)}&tipus_resposta_nova=${encodeURIComponent(typeInt)}`
    });
    $('#content_respostes_' + index).html(html);
  }

  /**
   * Omple una pregunta (enunciat, tipus, opcions, correctes i imatge) a l'índex 0-based `index`.
   */
  async function populateQuestion($, idEina, index, question, imageLookup) {
    const $statement = $('#v_nom_pregunta_' + index);
    if (!$statement.length) {
      throw new Error(`No s'ha trobat el camp #v_nom_pregunta_${index}.`);
    }
    $statement.val(question.statement);
    $(`input[name="ind_borrar_${index}"]`).val('0');

    const $typeSelect = $('#tipus_pregunta_' + index);
    const currentType = parseInt($typeSelect.val(), 10);
    if (currentType !== question.type) {
      await ajaxSetQuestionType($, idEina, index, question.type);
    }

    const $marker = $('#div_respostes_' + index);
    const $container = $('#content_respostes_' + index);

    if (question.type === 1 || question.type === 2) {
      if ($marker.length) {
        $marker.prevAll().remove();
        $('#i_num_respostes_' + index).val('0');
      }
      for (let j = 0; j < question.options.length; j++) {
        window.nova_resposta(Number(question.type), index);
        $('#v_nom_resposta_' + index + '_' + j).val(question.options[j].text);
      }
    } else if (question.type === 3) {
      if (question.options[0] && $('#v_nom_resposta_' + index + '_0').length) {
        $('#v_nom_resposta_' + index + '_0').val(question.options[0].text);
      }
      if (question.options[1] && $('#v_nom_resposta_' + index + '_1').length) {
        $('#v_nom_resposta_' + index + '_1').val(question.options[1].text);
      }
    }

    if (question.type === 1 || question.type === 3) {
      $container.find(`input[type="radio"][name="resposta_correcte_${index}"]`).prop('checked', false);
      if (question.correctPositions.length > 0) {
        const j = question.correctPositions[0];
        $container
          .find(`input[type="radio"][name="resposta_correcte_${index}"][value="${j}"]`)
          .prop('checked', true);
      }
    } else if (question.type === 2) {
      $container.find(`input[type="checkbox"][name^="resposta_correcte_${index}_"]`).prop('checked', false);
      for (const j of question.correctPositions) {
        $(`input[type="checkbox"][name="resposta_correcte_${index}_${j}"]`).prop('checked', true);
      }
    }

    let imageStatus = 'none';
    if (question.imageName) {
      const matchedFile = imageLookup.get(question.imageName.toLowerCase());
      const fileInputEl = document.querySelector(`input[type="file"][name="fitxer_${index}"]`);
      if (matchedFile && fileInputEl && assignFileToInput(fileInputEl, matchedFile)) {
        imageStatus = 'attached';
      } else {
        imageStatus = 'missing';
      }
    }

    return imageStatus;
  }

  /**
   * Redueix el formulari a 1 bloc buit i marca la resta per esborrar (sense desar automàticament).
   */
  async function clearAllQuestions($, idEina) {
    await ajaxSetQuestionCount($, idEina, 1);
    $('#v_nom_pregunta_0').val('');
    await ajaxSetQuestionType($, idEina, 0, 1);
    const $marker = $('#div_respostes_0');
    if ($marker.length) {
      $marker.prevAll().remove();
      $('#i_num_respostes_0').val('0');
    }
    $('input[name="ind_borrar_0"]').val('1');
  }

  /**
   * Normalitza un valor numèric introduït per l'usuari (accepta ',' o '.' i '+' opcional).
   */
  function parseWeightNumber(raw, label, fallback) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
      if (fallback !== undefined) return fallback;
      throw new Error(`Introdueix un valor numèric vàlid per a "${label}".`);
    }
    const normalized = trimmed.replace(',', '.').replace(/^\+/, '');
    const num = Number(normalized);
    if (!Number.isFinite(num)) {
      throw new Error(`Valor no vàlid a "${label}": "${trimmed}".`);
    }
    return num;
  }

  /**
   * Escala un valor introduït en base 10 al pes real per pregunta segons el nombre de preguntes de l'alumne.
   */
  function scaleBase10ToQuestionValue(base10Value, studentQuestionCount) {
    if (!studentQuestionCount || studentQuestionCount <= 0) {
      throw new Error("No s'ha pogut determinar el nombre de preguntes de l'alumne.");
    }
    const scaled = (base10Value * 10) / studentQuestionCount;
    return String(Number(scaled.toFixed(4)));
  }

  function getAssigId(form) {
    const pageAssig = new URLSearchParams(window.location.search).get('assig');
    if (pageAssig) return pageAssig;
    const action = form ? form.getAttribute('action') : '';
    if (action) {
      return new URL(action, window.location.href).searchParams.get('assig') || '';
    }
    return '';
  }

  function readPendingWeighting(idEina) {
    if (!idEina) return null;
    try {
      const raw = window.sessionStorage.getItem(WEIGHT_STORAGE_PREFIX + idEina);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writePendingWeighting(idEina, payload) {
    if (!idEina) return;
    try {
      if (!payload) {
        window.sessionStorage.removeItem(WEIGHT_STORAGE_PREFIX + idEina);
      } else {
        window.sessionStorage.setItem(WEIGHT_STORAGE_PREFIX + idEina, JSON.stringify(payload));
      }
    } catch (_) {
      // Ignorem errors d'emmagatzematge en entorns restringits
    }
  }

  /**
   * Envia la ponderació personalitzada global a l'endpoint oficial de Clickedu (sense desar preguntes pendents).
   */
  async function applyWeightingOnServer(assig, idEina, totalQuestions, weighting) {
    if (!assig || !idEina) {
      throw new Error("Falta l'identificador d'assignatura o d'eina per aplicar la ponderació.");
    }
    const maxIndex = Math.max(0, (parseInt(totalQuestions, 10) || 1) - 1);
    const params = new URLSearchParams({
      tipusPonderacio: 'personalitzada',
      valor_encertada: weighting.correct,
      valor_fallida: weighting.wrong,
      valor_blanc: weighting.blank,
      total_preguntes: String(maxIndex),
      ponderacio_total: '0'
    });

    const url = `eines_educatives.php?accio=update_ponderar_preguntes&assig=${encodeURIComponent(assig)}&id_eina=${encodeURIComponent(idEina)}`;
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: params.toString()
    });

    if (!response.ok) {
      throw new Error(`Resposta HTTP ${response.status} en desar la ponderació.`);
    }
  }

  function escapeCsvCell(value, delimiter = ';') {
    const str = String(value ?? '');
    if (str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  /**
   * Serialitza una llista de preguntes al format CSV estàndard de la plantilla (delimitador ';').
   */
  function serializeQuestionsToCsv(questions) {
    const maxOptions = Math.min(26, Math.max(4, ...questions.map((q) => q.options.length)));
    const headers = ['ID', 'Enunciat', 'Tipus'];
    for (let i = 0; i < maxOptions; i++) {
      headers.push(`Opció ${String.fromCharCode(65 + i)}`);
    }
    headers.push('Correctes', 'Imatge');

    const lines = [headers.map((h) => escapeCsvCell(h)).join(';')];
    questions.forEach((q, idx) => {
      const row = [String(idx + 1), q.statement, q.typeLabel];
      for (let i = 0; i < maxOptions; i++) {
        row.push(q.options[i] || '');
      }
      row.push(q.correct || '', q.imageName || '');
      lines.push(row.map((cell) => escapeCsvCell(cell)).join(';'));
    });

    return lines.join('\n');
  }

  /**
   * Obté el nom del fitxer seleccionat o ja desat prèviament a #fitxer_i.
   */
  function extractImageNameFromDom($, index) {
    const fileInput = document.querySelector(`input[type="file"][name="fitxer_${index}"]`);
    if (fileInput && fileInput.files && fileInput.files[0]) {
      return fileInput.files[0].name;
    }
    const $cell = $('#fitxer_' + index);
    if (!$cell.length) return '';

    const linkText = $cell.find('a').first().text().trim();
    if (linkText && /\.[a-z0-9]{2,5}$/i.test(linkText)) {
      return linkText;
    }
    const rawText = $cell.text().replace(/\s+/g, ' ').trim();
    const match = rawText.match(/([^\s/\\]+\.(?:png|jpe?g|gif|webp|svg|bmp|pdf))/i);
    return match ? match[1] : '';
  }

  /**
   * Llegeix les preguntes omplertes actualment al formulari de Clickedu (#formlespreguntes).
   */
  function collectQuestionsFromDom($) {
    const total = parseInt($('#num_preguntes').val(), 10) || $('[id^="v_nom_pregunta_"]').length;
    const questions = [];

    for (let i = 0; i < total; i++) {
      if ($(`input[name="ind_borrar_${i}"]`).val() === '1') continue;

      const $stmt = $('#v_nom_pregunta_' + i);
      if (!$stmt.length) continue;

      const statement = ($stmt.val() || '').trim();
      const typeVal = parseInt($('#tipus_pregunta_' + i).val(), 10) || 1;
      const $container = $('#content_respostes_' + i);

      const optionEls = $container.find(`[id^="v_nom_resposta_${i}_"]`).get();
      optionEls.sort((a, b) => {
        const ja = parseInt(a.id.split('_').pop(), 10) || 0;
        const jb = parseInt(b.id.split('_').pop(), 10) || 0;
        return ja - jb;
      });

      const options = [];
      const correctLetters = [];
      optionEls.forEach((el, pos) => {
        const j = el.id.split('_').pop();
        const text = ($(el).val() || '').trim();
        const letter = String.fromCharCode(65 + pos);
        options.push(text);

        let isCorrect = false;
        if (typeVal === 1 || typeVal === 3) {
          isCorrect = $container.find(`input[type="radio"][name="resposta_correcte_${i}"][value="${j}"]`).is(':checked');
        } else if (typeVal === 2) {
          isCorrect = $(`input[type="checkbox"][name="resposta_correcte_${i}_${j}"]`).is(':checked');
        }
        if (isCorrect) correctLetters.push(letter);
      });

      const imageName = extractImageNameFromDom($, i);
      const hasContent = statement !== '' || options.some((opt) => opt !== '') || imageName !== '';
      if (!hasContent) continue;

      let typeLabel = 'Simple';
      if (typeVal === 2) typeLabel = 'Múltiple';
      else if (typeVal === 3) typeLabel = 'Si/No';

      questions.push({
        statement,
        typeLabel,
        options,
        correct: correctLetters.join(','),
        imageName
      });
    }

    return questions;
  }

  function downloadCsvText(csvText, filename) {
    const blob = new Blob(['\uFEFF' + csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadSampleCsv() {
    downloadCsvText(SAMPLE_CSV, 'plantilla-clickedu.csv');
  }

  function triggerFormSave(form) {
    const nativeSubmitBtn = form.querySelector('input[type="submit"], button[type="submit"]');
    if (nativeSubmitBtn) {
      nativeSubmitBtn.click();
    } else if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.submit();
    }
  }

  /**
   * Crea un fragment DOM amb el resum de ponderació pintant Correcta en verd i Error en vermell.
   */
  function buildColoredWeightSummary(correctVal, blankVal, wrongVal) {
    const frag = document.createDocumentFragment();

    const correctSpan = document.createElement('span');
    correctSpan.style.color = '#1b5e20';
    correctSpan.style.fontWeight = 'bold';
    correctSpan.textContent = `Correcta: ${correctVal}`;

    const blankSpan = document.createElement('span');
    blankSpan.style.color = '#3c5266';
    blankSpan.textContent = `En blanc: ${blankVal}`;

    const wrongSpan = document.createElement('span');
    wrongSpan.style.color = '#b71c1c';
    wrongSpan.style.fontWeight = 'bold';
    wrongSpan.textContent = `Error: ${wrongVal}`;

    frag.appendChild(correctSpan);
    frag.appendChild(document.createTextNode(', '));
    frag.appendChild(blankSpan);
    frag.appendChild(document.createTextNode(', '));
    frag.appendChild(wrongSpan);

    return frag;
  }

  function mountImporterPanel() {
    const form = document.querySelector(FORM_SELECTOR);
    if (!form || document.getElementById(PANEL_ID)) return;

    const $ = window.jQuery;
    if (!$ || typeof window.nova_resposta !== 'function') return;

    injectDirtySaveStyles();

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.style.cssText = [
      'margin: 12px 0 16px 0',
      'padding: 14px 16px',
      'border: 1px solid #c5d4e3',
      'border-radius: 6px',
      'background: #f5f9fc',
      'font-family: Arial, Helvetica, sans-serif',
      'font-size: 13px',
      'color: #22303c',
      'display: flex',
      'justify-content: space-between',
      'align-items: stretch',
      'gap: 16px',
      'flex-wrap: wrap'
    ].join(';');

    panel.innerHTML = `
      <div style="flex:1 1 560px; min-width:280px;">
        <div style="margin-bottom:10px; position:relative;">
          <div style="display:flex; align-items:baseline; gap:6px; flex-wrap:wrap;">
            <span style="font-size:17px; font-weight:bold; color:#152536; letter-spacing:-0.2px;">Importador de preguntes des de CSV o ZIP</span>
            <span id="ce-instructions-trigger" style="font-size:13px; font-weight:bold; color:#1d6fa5; cursor:pointer; text-decoration:underline dotted;" title="Passa el cursor o fes clic per veure com funciona">- Instruccions</span>
          </div>
          <div id="ce-instructions-box" style="display:none; margin-top:6px; padding:8px 10px; background:#ffffff; border:1px solid #b8cfe5; border-radius:5px; font-size:12px; line-height:1.45; color:#22303c; box-shadow:0 2px 6px rgba(0,0,0,0.06);">
            <div><strong>1. Fitxer CSV:</strong> Prepara les preguntes seguint la plantilla (tipus <code>Simple</code>, <code>Múltiple</code> o <code>Si/No</code>, i columna <code>Imatge</code> opcional amb el nom exacte del fitxer, ex. <code>foto1.png</code>).</div>
            <div><strong>2. Imatges (2 opcions):</strong> Pots pujar un únic <strong>.zip</strong> (amb el CSV i les imatges junts) o bé seleccionar un <strong>.csv</strong> i anar afegint els fitxers a sota (de cop o d'un en un: s'aniran sumant).</div>
            <div><strong>3. Opcions del test:</strong> Pots barrejar preguntes i/o respostes i, si vols, limitar quantes preguntes respon cada alumne.</div>
            <div><strong>4. Ponderació i desament:</strong> Opcionalment defineix la puntuació sobre 10 (en negatiu si l'error resta, ex. <code>-0.25</code>). Prem <em>Importar al formulari</em> per omplir les preguntes i després <em>Guardar</em> per desar-ho tot.</div>
          </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:8px; padding:8px 10px; background:#eef6ee; border:1px solid #c8e0c9; border-radius:4px;">
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            <label style="display:inline-flex; align-items:center; gap:6px;">
              <strong>Fitxer CSV o ZIP:</strong>
              <input type="file" id="ce-csv-file" accept=".csv,.tsv,.txt,.zip">
            </label>
          </div>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <strong style="cursor:pointer;" id="ce-images-label">Fitxers per les preguntes (si cal):</strong>
            <button type="button" id="ce-images-btn" style="padding:2px 8px; cursor:pointer; font-size:12px;">Seleccionar fitxers…</button>
            <input type="file" id="ce-images-input" accept="image/*,.pdf" multiple style="display:none;">
            <span id="ce-images-status" style="color:#4a6075; font-size:12px;">Pots seleccionar-los de cop o anar-los pujant d'un en un (s'aniran sumant).</span>
            <a href="#" id="ce-clear-images-link" style="display:none; font-size:12px; font-weight:bold; color:#b71c1c; text-decoration:underline;">(buidar fitxers)</a>
          </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:8px; padding:7px 10px; background:#ebf3fa; border:1px solid #d4e3f1; border-radius:4px;">
          <div style="display:flex; gap:16px; align-items:center; flex-wrap:wrap;">
            <strong>Opcions del test:</strong>
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-rand-q">
              Preguntes aleatòries
            </label>
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-rand-a">
              Respostes aleatòries
            </label>
          </div>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-limit-enabled">
              Mostrar només una part de les preguntes
            </label>
            <span id="ce-limit-wrapper" style="display:none; align-items:center; gap:4px;">
              — Preguntes per alumne:
              <input type="number" id="ce-opt-limit-q" min="1" max="999" value="20" style="width:56px; padding:2px 4px; font-weight:bold;">
              <span id="ce-limit-pool-hint" style="color:#4a6075; font-size:12px;"></span>
            </span>
            <span id="ce-no-limit-hint" style="color:#1b5e20; font-size:12px;">— Sense límit (cada alumne les farà totes)</span>
          </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:10px; padding:7px 10px; background:#ebf3fa; border:1px solid #d4e3f1; border-radius:4px;">
          <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap;">
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-weight-enabled">
              <strong>Ponderació (sobre 10):</strong>
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px; color:#1b5e20; font-weight:bold;">
              Correcta:
              <input type="text" id="ce-weight-correct" placeholder="ex: 1" style="width:58px; padding:2px 5px; color:#1b5e20; font-weight:bold; border:1px solid #66bb6a; border-radius:4px; background:#ffffff;">
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px; color:#3c5266;">
              En blanc:
              <input type="text" id="ce-weight-blank" value="0" placeholder="0" style="width:50px; padding:2px 5px; color:#3c5266; border:1px solid #b0bec5; border-radius:4px; background:#ffffff;">
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px; color:#b71c1c; font-weight:bold;">
              Error:
              <input type="text" id="ce-weight-wrong" placeholder="ex: -0.25" style="width:62px; padding:2px 5px; color:#b71c1c; font-weight:bold; border:1px solid #e57373; border-radius:4px; background:#ffffff;">
              <span style="color:#6b4f00; font-size:11px; font-weight:bold;">(Important: si ha de restar, cal posar el valor en negatiu, ex. -0.25)</span>
            </label>
          </div>
          <div id="ce-weight-preview" style="color:#2b4c6f; font-size:11px; display:none;"></div>
          <div id="ce-weight-note" style="padding:6px 8px; background:#fff3cd; border:1px solid #ffe69c; border-radius:4px; color:#856404; font-size:12px; display:none;"></div>
        </div>
        <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
          <button type="button" id="ce-import-btn" class="botoU" disabled style="cursor:pointer; opacity:0.6;">
            Importar al formulari
          </button>
          <button type="button" id="ce-clear-all-btn" class="boto_vermell_petit2 Petit" style="cursor:pointer;">
            Esborrar totes les preguntes
          </button>
          <span id="ce-status-msg" style="color:#3c5266;">Selecciona un fitxer CSV o ZIP per previsualitzar les preguntes.</span>
        </div>
        <div id="ce-warnings-box" style="margin-top:8px; color:#8a4b00; font-size:12px; display:none;"></div>
      </div>

      <div style="display:flex; flex-direction:column; justify-content:space-between; align-items:stretch; gap:12px; min-width:190px;">
        <div style="display:flex; flex-direction:column; gap:6px; align-items:stretch;">
          <button type="button" id="ce-download-template" class="boto_vermell_petit2 Petit" style="cursor:pointer;">
            Descarregar plantilla CSV
          </button>
          <button type="button" id="ce-export-csv-btn" class="boto_vermell_petit2 Petit" style="cursor:pointer;">
            Descarregar test actual (CSV)
          </button>
        </div>
        <button type="button" id="ce-top-save-btn" class="botoU" style="cursor:pointer; text-align:center;">
          Guardar
        </button>
      </div>
    `;

    form.parentNode.insertBefore(panel, form);

    const instructionsTrigger = panel.querySelector('#ce-instructions-trigger');
    const instructionsBox = panel.querySelector('#ce-instructions-box');
    const fileInput = panel.querySelector('#ce-csv-file');
    const imagesLabel = panel.querySelector('#ce-images-label');
    const imagesBtn = panel.querySelector('#ce-images-btn');
    const imagesInput = panel.querySelector('#ce-images-input');
    const imagesStatus = panel.querySelector('#ce-images-status');
    const clearImagesLink = panel.querySelector('#ce-clear-images-link');
    const importBtn = panel.querySelector('#ce-import-btn');
    const clearAllBtn = panel.querySelector('#ce-clear-all-btn');
    const topSaveBtn = panel.querySelector('#ce-top-save-btn');
    const statusMsg = panel.querySelector('#ce-status-msg');
    const warningsBox = panel.querySelector('#ce-warnings-box');
    const randQCheckbox = panel.querySelector('#ce-opt-rand-q');
    const limitEnabledCheckbox = panel.querySelector('#ce-opt-limit-enabled');
    const limitWrapper = panel.querySelector('#ce-limit-wrapper');
    const limitQInput = panel.querySelector('#ce-opt-limit-q');
    const limitPoolHint = panel.querySelector('#ce-limit-pool-hint');
    const noLimitHint = panel.querySelector('#ce-no-limit-hint');
    const randACheckbox = panel.querySelector('#ce-opt-rand-a');
    const weightEnabledCheckbox = panel.querySelector('#ce-opt-weight-enabled');
    const weightCorrectInput = panel.querySelector('#ce-weight-correct');
    const weightBlankInput = panel.querySelector('#ce-weight-blank');
    const weightWrongInput = panel.querySelector('#ce-weight-wrong');
    const weightPreview = panel.querySelector('#ce-weight-preview');
    const weightNote = panel.querySelector('#ce-weight-note');
    const idEinaPage = $('#id_eina_educativa').val();
    const assigId = getAssigId(form);

    let hasUnsavedChanges = false;
    function setUnsavedChanges(dirty) {
      hasUnsavedChanges = Boolean(dirty);
      const nativeBtn = form.querySelector('input[type="submit"], button[type="submit"]');
      if (hasUnsavedChanges) {
        topSaveBtn.classList.add('ce-save-dirty');
        topSaveBtn.textContent = 'Guardar * (canvis pendents)';
        topSaveBtn.title = 'Hi ha canvis pendents de desar a Clickedu';
        if (nativeBtn) {
          nativeBtn.classList.add('ce-save-dirty');
          if (!nativeBtn.dataset.ceOrigLabel) {
            nativeBtn.dataset.ceOrigLabel = nativeBtn.tagName === 'INPUT' ? nativeBtn.value : nativeBtn.textContent;
          }
          if (nativeBtn.tagName === 'INPUT') {
            nativeBtn.value = `${nativeBtn.dataset.ceOrigLabel} *`;
          } else {
            nativeBtn.textContent = `${nativeBtn.dataset.ceOrigLabel} *`;
          }
        }
      } else {
        topSaveBtn.classList.remove('ce-save-dirty');
        topSaveBtn.textContent = 'Guardar';
        topSaveBtn.title = '';
        if (nativeBtn) {
          nativeBtn.classList.remove('ce-save-dirty');
          if (nativeBtn.dataset.ceOrigLabel) {
            if (nativeBtn.tagName === 'INPUT') {
              nativeBtn.value = nativeBtn.dataset.ceOrigLabel;
            } else {
              nativeBtn.textContent = nativeBtn.dataset.ceOrigLabel;
            }
          }
        }
      }
    }

    let instructionsPinned = false;
    instructionsTrigger.addEventListener('mouseenter', () => {
      instructionsBox.style.display = 'block';
    });
    instructionsTrigger.addEventListener('mouseleave', () => {
      if (!instructionsPinned) {
        instructionsBox.style.display = 'none';
      }
    });
    instructionsTrigger.addEventListener('click', () => {
      instructionsPinned = !instructionsPinned;
      instructionsBox.style.display = instructionsPinned ? 'block' : 'none';
    });

    imagesBtn.addEventListener('click', () => imagesInput.click());
    imagesLabel.addEventListener('click', () => imagesInput.click());

    let parsedData = null;
    const zipImagesMap = new Map();
    const manualImagesMap = new Map();

    // Inicialitzem les opcions del panell amb l'estat actual del formulari
    randQCheckbox.checked = $('#ind_aleatori').is(':checked');
    const currentLimit = parseInt($('#num_preg_limit').val(), 10);
    const initialTotal = parseInt($('#num_preguntes').val(), 10) || 0;
    if (!Number.isNaN(currentLimit) && currentLimit > 0) {
      limitQInput.value = String(currentLimit);
      limitEnabledCheckbox.checked = initialTotal === 0 || currentLimit < initialTotal;
    } else {
      limitEnabledCheckbox.checked = false;
    }
    randACheckbox.checked = $('#ind_aleatori_respostes').is(':checked');

    function getCombinedImagesMap() {
      const combined = new Map(zipImagesMap);
      for (const [k, v] of manualImagesMap.entries()) {
        combined.set(k, v);
      }
      return combined;
    }

    function refreshImagesFeedback() {
      const combinedMap = getCombinedImagesMap();
      const selectedCount = combinedMap.size;
      clearImagesLink.style.display = manualImagesMap.size > 0 ? 'inline' : 'none';

      const namesList = Array.from(combinedMap.values()).map((f) => f.name);
      const previewNames =
        namesList.length <= 3
          ? namesList.join(', ')
          : `${namesList.slice(0, 3).join(', ')} +${namesList.length - 3} més`;

      if (!parsedData) {
        if (selectedCount > 0) {
          imagesStatus.style.color = '#1b5e20';
          imagesStatus.textContent = `${selectedCount} fitxer${selectedCount === 1 ? '' : 's'} acumulat${selectedCount === 1 ? '' : 's'} (${previewNames}). Pots seguir afegint-ne.`;
        } else {
          imagesStatus.style.color = '#4a6075';
          imagesStatus.textContent =
            "Pots seleccionar-los de cop o anar-los pujant d'un en un (s'aniran sumant).";
        }
        return;
      }

      const requiredImages = parsedData.questions.map((q) => q.imageName).filter(Boolean);
      if (requiredImages.length === 0) {
        imagesStatus.style.color = '#4a6075';
        imagesStatus.textContent =
          selectedCount > 0
            ? `${selectedCount} fitxers acumulats (${previewNames}) — el CSV no indica cap imatge.`
            : 'Aquest CSV no té cap imatge associada.';
        return;
      }

      const foundCount = requiredImages.filter((name) => combinedMap.has(name.toLowerCase())).length;
      const missingCount = requiredImages.length - foundCount;
      const sourceNote = zipImagesMap.size > 0 ? ' (ZIP + afegits)' : '';
      if (missingCount === 0) {
        imagesStatus.style.color = '#1b5e20';
        imagesStatus.textContent = `Tots els fitxers del CSV llestos (${foundCount}/${requiredImages.length})${sourceNote}.`;
      } else {
        imagesStatus.style.color = '#8a4b00';
        imagesStatus.textContent = `Fitxers vinculats: ${foundCount}/${requiredImages.length}${sourceNote} (en falten ${missingCount} — pots afegir-ne més).`;
      }
    }

    imagesInput.addEventListener('change', () => {
      const files = imagesInput.files ? Array.from(imagesInput.files) : [];
      for (const f of files) {
        manualImagesMap.set(f.name.toLowerCase(), f);
      }
      imagesInput.value = '';
      refreshImagesFeedback();
    });

    clearImagesLink.addEventListener('click', (e) => {
      e.preventDefault();
      manualImagesMap.clear();
      imagesInput.value = '';
      refreshImagesFeedback();
    });

    // Si s'acaba de prémer "Guardar" després d'importar, apliquem ara la ponderació pendent
    const pendingWeight = readPendingWeighting(idEinaPage);
    if (pendingWeight && pendingWeight.armedOnSave) {
      writePendingWeighting(idEinaPage, null);
      weightEnabledCheckbox.checked = true;
      weightCorrectInput.value = pendingWeight.base10Correct ?? pendingWeight.correct;
      weightBlankInput.value = pendingWeight.base10Blank ?? pendingWeight.blank;
      weightWrongInput.value = pendingWeight.base10Wrong ?? pendingWeight.wrong;
      statusMsg.style.color = '#3c5266';
      statusMsg.textContent = 'Test desat. Aplicant ponderació personalitzada…';
      applyWeightingOnServer(assigId, idEinaPage, $('#num_preguntes').val(), pendingWeight)
        .then(() => {
          $('input[name="ponderacio"]').val('personalitzada');
          setUnsavedChanges(false);
          statusMsg.style.color = '#1b5e20';
          statusMsg.replaceChildren(
            document.createTextNode(
              `Test desat i ponderació aplicada (${pendingWeight.studentQuestions} preguntes/alumne → `
            ),
            buildColoredWeightSummary(pendingWeight.correct, pendingWeight.blank, pendingWeight.wrong),
            document.createTextNode(').')
          );
        })
        .catch((err) => {
          statusMsg.style.color = '#b71c1c';
          statusMsg.textContent = `Test desat, però no s'ha pogut aplicar la ponderació automàticament: ${err.message}`;
        });
    } else if (pendingWeight) {
      weightEnabledCheckbox.checked = true;
      weightCorrectInput.value = pendingWeight.base10Correct ?? pendingWeight.correct;
      weightBlankInput.value = pendingWeight.base10Blank ?? pendingWeight.blank;
      weightWrongInput.value = pendingWeight.base10Wrong ?? pendingWeight.wrong;
      setUnsavedChanges(true);
    }

    function getActiveFormQuestionCount() {
      const total = parseInt($('#num_preguntes').val(), 10) || 0;
      let active = 0;
      for (let i = 0; i < total; i++) {
        if ($(`input[name="ind_borrar_${i}"]`).val() !== '1') {
          active++;
        }
      }
      return active > 0 ? active : total;
    }

    function refreshLimitOptionsUi() {
      const pool = parsedData ? parsedData.questions.length : getActiveFormQuestionCount();
      if (limitEnabledCheckbox.checked) {
        limitWrapper.style.display = 'inline-flex';
        noLimitHint.style.display = 'none';
        if (pool > 0) {
          limitQInput.max = String(pool);
          const cur = parseInt(limitQInput.value, 10);
          if (!Number.isNaN(cur) && cur > pool) {
            limitQInput.value = String(pool);
          }
          limitPoolHint.textContent = `(de ${pool} disponibles)`;
        } else {
          limitQInput.max = '999';
          limitPoolHint.textContent = '';
        }
      } else {
        limitWrapper.style.display = 'none';
        noLimitHint.style.display = 'inline';
        noLimitHint.textContent =
          pool > 0
            ? `— Sense límit (cada alumne farà les ${pool} preguntes)`
            : '— Sense límit (cada alumne les farà totes)';
      }
    }

    /**
     * Determina quantes preguntes respondrà realment cada alumne.
     */
    function resolveStudentQuestionCount(totalPoolCount) {
      const pool = totalPoolCount > 0 ? totalPoolCount : getActiveFormQuestionCount();
      if (limitEnabledCheckbox.checked) {
        const limitVal = Math.max(1, parseInt(limitQInput.value, 10) || 1);
        return pool > 0 ? Math.min(pool, limitVal) : limitVal;
      }
      return pool;
    }

    function readValidatedWeightConfig(totalPoolCount) {
      if (!weightEnabledCheckbox.checked) return null;
      const base10Correct = parseWeightNumber(weightCorrectInput.value, 'Correcta');
      const base10Blank = parseWeightNumber(weightBlankInput.value, 'En blanc', 0);
      const base10Wrong = parseWeightNumber(weightWrongInput.value, 'Error', 0);
      const studentQuestions = resolveStudentQuestionCount(totalPoolCount);

      return {
        base10Correct: String(base10Correct),
        base10Blank: String(base10Blank),
        base10Wrong: String(base10Wrong),
        studentQuestions,
        correct: scaleBase10ToQuestionValue(base10Correct, studentQuestions),
        blank: scaleBase10ToQuestionValue(base10Blank, studentQuestions),
        wrong: scaleBase10ToQuestionValue(base10Wrong, studentQuestions)
      };
    }

    function refreshWeightFeedback() {
      refreshLimitOptionsUi();
      const rawWrong = weightWrongInput.value.trim().replace(',', '.').replace(/^\+/, '');
      const numWrong = Number(rawWrong);
      if (rawWrong !== '' && Number.isFinite(numWrong) && numWrong > 0) {
        weightNote.style.display = 'block';
        weightNote.textContent = `Atenció: has posat "${rawWrong}" (en positiu) al camp Error. A Clickedu aquest valor se suma; si vols que resti punts, posa-ho en negatiu (ex: -${rawWrong}).`;
      } else {
        weightNote.style.display = 'none';
        weightNote.textContent = '';
      }

      if (!weightEnabledCheckbox.checked) {
        weightPreview.style.display = 'none';
        weightPreview.textContent = '';
        return;
      }

      const poolCount = parsedData ? parsedData.questions.length : getActiveFormQuestionCount();
      const studentCount = resolveStudentQuestionCount(poolCount);
      if (!studentCount || studentCount <= 0) {
        weightPreview.style.display = 'block';
        weightPreview.textContent = 'Càlcul per pregunta: pendent de definir el nombre de preguntes.';
        return;
      }

      try {
        const c = scaleBase10ToQuestionValue(parseWeightNumber(weightCorrectInput.value, 'Correcta'), studentCount);
        const b = scaleBase10ToQuestionValue(parseWeightNumber(weightBlankInput.value, 'En blanc', 0), studentCount);
        const w = scaleBase10ToQuestionValue(parseWeightNumber(weightWrongInput.value, 'Error', 0), studentCount);
        weightPreview.style.display = 'block';
        weightPreview.replaceChildren(
          document.createTextNode(
            `Valor real per pregunta a Clickedu (sobre ${studentCount} preguntes per alumne): `
          ),
          buildColoredWeightSummary(c, b, w),
          document.createTextNode('.')
        );
      } catch (_) {
        weightPreview.style.display = 'block';
        weightPreview.textContent = `Es calcularà sobre ${studentCount} preguntes per alumne (fórmula: valor × 10 / ${studentCount}).`;
      }
    }

    [weightCorrectInput, weightBlankInput, weightWrongInput].forEach((input) => {
      input.addEventListener('input', () => {
        if (input !== weightBlankInput && input.value.trim() !== '') {
          weightEnabledCheckbox.checked = true;
        }
        setUnsavedChanges(true);
        refreshWeightFeedback();
      });
    });
    [weightEnabledCheckbox, randQCheckbox, randACheckbox, limitEnabledCheckbox, limitQInput].forEach((el) => {
      el.addEventListener('change', () => {
        setUnsavedChanges(true);
        refreshWeightFeedback();
      });
      el.addEventListener('input', () => {
        setUnsavedChanges(true);
        refreshWeightFeedback();
      });
    });
    refreshWeightFeedback();

    // Detectem també qualsevol edició manual al formulari natiu de Clickedu
    form.addEventListener('input', () => setUnsavedChanges(true));
    form.addEventListener('change', () => setUnsavedChanges(true));
    form.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('.clickedu_checkbox_img, .clickedu_radio_img, img[onclick]')) {
        setUnsavedChanges(true);
      }
    });

    form.addEventListener('submit', () => {
      try {
        const cfg = readValidatedWeightConfig(getActiveFormQuestionCount());
        if (cfg) {
          writePendingWeighting(idEinaPage, { ...cfg, armedOnSave: true });
        } else {
          writePendingWeighting(idEinaPage, null);
        }
      } catch (_) {
        // Si els camps són incomplets en desar manualment, no bloquegem el desament de Clickedu
      }
    });

    topSaveBtn.addEventListener('click', () => {
      triggerFormSave(form);
    });

    panel.querySelector('#ce-download-template').addEventListener('click', downloadSampleCsv);

    panel.querySelector('#ce-export-csv-btn').addEventListener('click', () => {
      const questions = collectQuestionsFromDom($);
      if (questions.length === 0) {
        statusMsg.style.color = '#8a4b00';
        statusMsg.textContent = 'No hi ha cap pregunta omplerta al formulari per exportar.';
        return;
      }
      const csvText = serializeQuestionsToCsv(questions);
      const filename = `clickedu-test-${idEinaPage || 'export'}.csv`;
      downloadCsvText(csvText, filename);
      statusMsg.style.color = '#1b5e20';
      statusMsg.textContent = `Exportades ${questions.length} preguntes a "${filename}".`;
    });

    clearAllBtn.addEventListener('click', async () => {
      const proceed = window.confirm(
        'Vols esborrar totes les preguntes del formulari actual?\n\nAixò deixarà el formulari buit (caldrà prémer "Guardar" si vols desar-lo així, o bé importar un CSV nou).'
      );
      if (!proceed) return;

      const idEina = $('#id_eina_educativa').val();
      clearAllBtn.disabled = true;
      importBtn.disabled = true;
      warningsBox.style.display = 'none';
      warningsBox.replaceChildren();

      try {
        statusMsg.style.color = '#3c5266';
        statusMsg.textContent = 'Esborrant totes les preguntes del formulari…';
        await clearAllQuestions($, idEina);
        setUnsavedChanges(true);
        refreshWeightFeedback();
        statusMsg.style.color = '#1b5e20';
        statusMsg.textContent = 'Formulari buidat. Pots importar un CSV/ZIP nou o prémer "Guardar" per confirmar.';
      } catch (err) {
        statusMsg.style.color = '#b71c1c';
        statusMsg.textContent = `Error en esborrar les preguntes: ${err.message}`;
      } finally {
        clearAllBtn.disabled = false;
        if (parsedData) {
          importBtn.disabled = false;
          importBtn.style.opacity = '1';
        }
      }
    });

    fileInput.addEventListener('change', async () => {
      warningsBox.style.display = 'none';
      warningsBox.replaceChildren();
      parsedData = null;
      zipImagesMap.clear();
      importBtn.disabled = true;
      importBtn.style.opacity = '0.6';

      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        statusMsg.textContent = 'Selecciona un fitxer CSV o ZIP per previsualitzar les preguntes.';
        refreshWeightFeedback();
        refreshImagesFeedback();
        return;
      }

      try {
        let text = '';
        let zipBadge = '';

        if (/\.zip$/i.test(file.name)) {
          statusMsg.style.color = '#3c5266';
          statusMsg.textContent = 'Descomprimint el paquet ZIP…';
          const extracted = await extractZipPackage(file);
          text = extracted.csvText;
          for (const imgFile of extracted.imageFiles) {
            zipImagesMap.set(imgFile.name.toLowerCase(), imgFile);
          }
          zipBadge = ` [ZIP: ${extracted.csvName} + ${extracted.imageFiles.length} img]`;
        } else {
          text = await readCsvFileText(file);
        }

        parsedData = buildQuestionsFromCsv(text);

        const simpleCount = parsedData.questions.filter((q) => q.type === 1).length;
        const multiCount = parsedData.questions.filter((q) => q.type === 2).length;
        const yesNoCount = parsedData.questions.filter((q) => q.type === 3).length;
        const delimLabel = parsedData.delimiter === '\t' ? 'TAB' : `"${parsedData.delimiter}"`;

        const breakdown = [`${simpleCount} simples`, `${multiCount} múltiples`];
        if (yesNoCount > 0) breakdown.push(`${yesNoCount} Sí/No`);

        statusMsg.style.color = '#1b5e20';
        statusMsg.textContent = `Llest: ${parsedData.questions.length} preguntes (${breakdown.join(', ')}) — delimitador ${delimLabel}${zipBadge}.`;

        if (parsedData.warnings.length > 0) {
          warningsBox.style.display = 'block';
          warningsBox.replaceChildren();
          parsedData.warnings.slice(0, 8).forEach((w) => {
            const line = document.createElement('div');
            line.textContent = `• ${w}`;
            warningsBox.appendChild(line);
          });
          if (parsedData.warnings.length > 8) {
            const more = document.createElement('div');
            more.textContent = `… i ${parsedData.warnings.length - 8} avisos més.`;
            warningsBox.appendChild(more);
          }
        }

        importBtn.disabled = false;
        importBtn.style.opacity = '1';
        refreshWeightFeedback();
        refreshImagesFeedback();
      } catch (err) {
        statusMsg.style.color = '#b71c1c';
        statusMsg.textContent = `Error llegint el fitxer: ${err.message}`;
        refreshWeightFeedback();
        refreshImagesFeedback();
      }
    });

    importBtn.addEventListener('click', async () => {
      if (!parsedData) return;
      const total = parsedData.questions.length;
      let weightConfig = null;
      try {
        weightConfig = readValidatedWeightConfig(total);
      } catch (err) {
        statusMsg.style.color = '#b71c1c';
        statusMsg.textContent = err.message;
        return;
      }

      const idEina = $('#id_eina_educativa').val();
      const currentTotal = parseInt($('#num_preguntes').val(), 10) || 0;

      if (currentTotal > 0) {
        const proceed = window.confirm(
          `Aquesta acció regenerarà el formulari a ${total} preguntes i substituirà les preguntes actuals no desades.\n\nVols continuar?`
        );
        if (!proceed) return;
      }

      importBtn.disabled = true;
      importBtn.style.opacity = '0.6';

      try {
        statusMsg.style.color = '#3c5266';
        statusMsg.textContent = `Generant ${total} blocs de pregunta a Clickedu…`;

        await ajaxSetQuestionCount($, idEina, total);

        setClickeduCheckbox($, '#ind_aleatori', randQCheckbox.checked);
        if (limitEnabledCheckbox.checked) {
          const limitVal = Math.min(total, Math.max(1, parseInt(limitQInput.value, 10) || total));
          $('#num_preg_limit').val(String(limitVal));
        } else {
          $('#num_preg_limit').val('');
        }
        setClickeduCheckbox($, '#ind_aleatori_respostes', randACheckbox.checked);

        const combinedImagesMap = getCombinedImagesMap();
        let attachedImagesCount = 0;
        const missingImagesList = [];

        for (let i = 0; i < total; i++) {
          statusMsg.textContent = `Important pregunta ${i + 1} de ${total}…`;
          const imgRes = await populateQuestion($, idEina, i, parsedData.questions[i], combinedImagesMap);
          if (imgRes === 'attached') {
            attachedImagesCount++;
          } else if (imgRes === 'missing') {
            missingImagesList.push(`Pregunta ${i + 1}: falta adjuntar "${parsedData.questions[i].imageName}"`);
          }
        }

        if (missingImagesList.length > 0) {
          warningsBox.style.display = 'block';
          warningsBox.replaceChildren();
          missingImagesList.slice(0, 8).forEach((msg) => {
            const line = document.createElement('div');
            line.textContent = `• ${msg}`;
            warningsBox.appendChild(line);
          });
          if (missingImagesList.length > 8) {
            const more = document.createElement('div');
            more.textContent = `… i ${missingImagesList.length - 8} imatges pendents més.`;
            warningsBox.appendChild(more);
          }
        } else {
          warningsBox.style.display = 'none';
          warningsBox.replaceChildren();
        }

        const imgSummary =
          attachedImagesCount > 0
            ? ` (${attachedImagesCount} imatge${attachedImagesCount === 1 ? '' : 's'} adjuntada${attachedImagesCount === 1 ? '' : 'es'})`
            : '';

        setUnsavedChanges(true);

        if (weightConfig) {
          writePendingWeighting(idEina, { ...weightConfig, armedOnSave: false });
          statusMsg.style.color = '#1b5e20';
          statusMsg.replaceChildren(
            document.createTextNode(
              `Fet! S'han importat ${total} preguntes${imgSummary}. Prem "Guardar" per desar i aplicar la ponderació (${weightConfig.studentQuestions} preg./alumne → `
            ),
            buildColoredWeightSummary(weightConfig.correct, weightConfig.blank, weightConfig.wrong),
            document.createTextNode(').')
          );
        } else {
          writePendingWeighting(idEina, null);
          statusMsg.style.color = '#1b5e20';
          statusMsg.textContent = `Fet! S'han importat ${total} preguntes${imgSummary}. Revisa-les i prem "Guardar" quan vulguis.`;
        }
      } catch (err) {
        statusMsg.style.color = '#b71c1c';
        statusMsg.textContent = `Error durant la importació: ${err.message}`;
      } finally {
        importBtn.disabled = false;
        importBtn.style.opacity = '1';
      }
    });
  }

  function mountPonderacioHelper() {
    const weightForm = document.querySelector(WEIGHT_FORM_SELECTOR);
    if (!weightForm) return;
    const $ = window.jQuery;
    if (!$) return;

    const idEina = new URLSearchParams(window.location.search).get('id_eina');
    const pending = readPendingWeighting(idEina);
    if (!pending) return;

    const $radio = $('input[name="tipusPonderacio"][value="personalitzada"]');
    const $radioImg = $radio.siblings('.clickedu_radio_img');
    if ($radioImg.length && !$radio.is(':checked')) {
      $radioImg.trigger('click');
    } else if ($radio.length) {
      $radio.prop('checked', true).trigger('change');
    }

    $('#valor_encertada').val(pending.correct);
    $('#valor_blanc').val(pending.blank);
    $('#valor_fallida').val(pending.wrong);
    writePendingWeighting(idEina, null);
  }

  mountImporterPanel();
  mountPonderacioHelper();
})();
