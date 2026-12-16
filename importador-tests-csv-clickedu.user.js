// ==UserScript==
// @name         Importador de tests CSV a Clickedu
// @author       Bernat Cortina Simon
// @license      Llicència Cafè-ware: d'ús lliure, però si t'estalvia feina s'ha de donar les gràcies i convidar l'autor a un cafè ☕
// @namespace    https://github.com/bernatcortina/importador-tests-csv-clickedu
// @version      0.9.9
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
  const WEIGHT_STORAGE_PREFIX = 'ce_pending_weighting_';

  const SAMPLE_CSV = [
    'ID;Enunciat;Tipus;Opció A;Opció B;Opció C;Opció D;Correctes;Imatge',
    '1;Què significa CCO en un correu electrònic?;Simple;Còpia oculta;Còpia ordinària;Correu oficial;Cap de les anteriors;A;',
    '2;Quins dels següents són navegadors web?;Múltiple;Firefox;LibreOffice Writer;Chromium;GIMP;A,C;',
    '3;Segons la imatge, és clar el missatge?;Si/No;Sí;No;;;A;campusNadal.png'
  ].join('\n');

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

        <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:12px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; background:#ffffff; padding:8px 10px; border:1px solid #dce6f0; border-radius:5px;">
            <label for="ce-csv-file" style="font-weight:bold; color:#1f2d3d;">1. Fitxer CSV o ZIP:</label>
            <input type="file" id="ce-csv-file" accept=".csv,.tsv,.zip,text/csv,application/zip" style="font-size:12px;" />
            <button type="button" id="ce-csv-sample" style="margin-left:auto; padding:5px 10px; font-size:12px; cursor:pointer; background:#e9eff5; border:1px solid #b8c7d6; border-radius:4px; color:#22303c;">Descarregar plantilla CSV</button>
          </div>

          <div style="background:#ffffff; padding:8px 10px; border:1px solid #dce6f0; border-radius:5px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <label for="ce-img-files" style="font-weight:bold; color:#1f2d3d;">2. Fitxers d'imatge (opcional):</label>
              <input type="file" id="ce-img-files" accept="image/*,.pdf" multiple style="font-size:12px;" />
              <button type="button" id="ce-clear-imgs" style="display:none; margin-left:auto; padding:3px 8px; font-size:11px; cursor:pointer; background:#fce8e6; border:1px solid #e6a8a1; border-radius:4px; color:#8a1f11;">Treure imatges</button>
            </div>
            <div id="ce-img-list" style="margin-top:6px; font-size:11.5px; color:#4a6075;">Cap imatge addicional seleccionada (pots afegir-ne més d'una vegada i s'aniran sumant).</div>
          </div>

          <div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap; background:#ffffff; padding:8px 10px; border:1px solid #dce6f0; border-radius:5px; font-size:12.5px;">
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-rand-q" />
              <span>Preguntes aleatòries</span>
            </label>
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-rand-a" />
              <span>Respostes aleatòries</span>
            </label>
            <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" id="ce-opt-limit-q" />
              <span>Limitar preguntes a fer:</span>
              <input type="number" id="ce-opt-limit-num" min="1" step="1" placeholder="Ex: 10" disabled style="width:62px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; background:#f2f5f8;" />
            </label>
          </div>

          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; background:#ffffff; padding:8px 10px; border:1px solid #dce6f0; border-radius:5px; font-size:12.5px;">
            <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; font-weight:bold; color:#1f2d3d;">
              <input type="checkbox" id="ce-opt-weight" />
              <span>Ponderació sobre 10:</span>
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px;">
              <span style="color:#1b5e20; font-weight:bold;">Correcta:</span>
              <input type="text" id="ce-weight-correct" value="1" disabled style="width:52px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; background:#f2f5f8; text-align:right;" />
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px;">
              <span>En blanc:</span>
              <input type="text" id="ce-weight-blank" value="0" disabled style="width:52px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; background:#f2f5f8; text-align:right;" />
            </label>
            <label style="display:inline-flex; align-items:center; gap:4px;">
              <span style="color:#b71c1c; font-weight:bold;">Error:</span>
              <input type="text" id="ce-weight-wrong" value="0" disabled placeholder="-0.25" style="width:56px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; background:#f2f5f8; text-align:right;" />
            </label>
            <span id="ce-weight-preview" style="font-size:11.5px; color:#52667a;"></span>
          </div>
        </div>

        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button type="button" id="ce-csv-run" style="padding:7px 14px; font-size:13px; font-weight:bold; cursor:pointer; background:#1d6fa5; color:#fff; border:1px solid #155682; border-radius:4px;">Importar al formulari</button>
          <button type="button" id="ce-csv-export" style="padding:7px 12px; font-size:12.5px; font-weight:bold; cursor:pointer; background:#2e7d32; color:#fff; border:1px solid #1b5e20; border-radius:4px;">Exportar a CSV</button>
          <button type="button" id="ce-csv-clear" style="padding:7px 12px; font-size:12.5px; cursor:pointer; background:#fff; color:#a61d24; border:1px solid #d9a7aa; border-radius:4px;">Esborrar totes les preguntes</button>
        </div>

        <div id="ce-csv-status" style="margin-top:9px; font-size:12.5px; line-height:1.45;"></div>
      </div>

      <div style="flex:0 0 210px; min-width:190px; display:flex; flex-direction:column; justify-content:center; align-items:center; gap:8px; padding:12px 14px; background:#ffffff; border:1.5px solid #c5d4e3; border-radius:6px; text-align:center;">
        <button type="button" id="ce-panel-save-btn" style="width:100%; padding:13px 16px; font-size:16px; font-weight:bold; cursor:pointer; background:#2b7a0b; color:#ffffff; border:1px solid #1e5707; border-radius:6px; box-shadow:0 2px 5px rgba(0,0,0,0.12);">Guardar</button>
        <div id="ce-panel-save-hint" style="font-size:11.5px; color:#52667a; line-height:1.35;">Desa els canvis del qüestionari i aplica la ponderació.</div>
      </div>
    `;

    form.parentNode.insertBefore(panel, form);

    const instructionsTrigger = panel.querySelector('#ce-instructions-trigger');
    const instructionsBox = panel.querySelector('#ce-instructions-box');
    const fileInput = panel.querySelector('#ce-csv-file');
    const imgInput = panel.querySelector('#ce-img-files');
    const clearImgsBtn = panel.querySelector('#ce-clear-imgs');
    const imgListEl = panel.querySelector('#ce-img-list');
    const randQCheckbox = panel.querySelector('#ce-opt-rand-q');
    const randACheckbox = panel.querySelector('#ce-opt-rand-a');
    const limitQCheckbox = panel.querySelector('#ce-opt-limit-q');
    const limitNumInput = panel.querySelector('#ce-opt-limit-num');
    const weightCheckbox = panel.querySelector('#ce-opt-weight');
    const weightCorrectInput = panel.querySelector('#ce-weight-correct');
    const weightBlankInput = panel.querySelector('#ce-weight-blank');
    const weightWrongInput = panel.querySelector('#ce-weight-wrong');
    const weightPreviewEl = panel.querySelector('#ce-weight-preview');
    const sampleBtn = panel.querySelector('#ce-csv-sample');
    const runBtn = panel.querySelector('#ce-csv-run');
    const exportBtn = panel.querySelector('#ce-csv-export');
    const clearBtn = panel.querySelector('#ce-csv-clear');
    const panelSaveBtn = panel.querySelector('#ce-panel-save-btn');
    const panelSaveHint = panel.querySelector('#ce-panel-save-hint');
    const statusEl = panel.querySelector('#ce-csv-status');

    // Mapa acumulatiu d'imatges seleccionades pel docent (clau en minúscules -> File)
    const accumulatedImages = new Map();
    let hasUnsavedChanges = false;
    let lastImportedQuestionCount = null;
    let isSubmittingWithWeight = false;

    const idEina = $('input[name="id_eina"]').val() || new URLSearchParams(window.location.search).get('id_eina') || '';
    const assig = getAssigId(form);

    function markDirty(dirty, customHint) {
      hasUnsavedChanges = Boolean(dirty);
      if (hasUnsavedChanges) {
        panelSaveBtn.textContent = 'Guardar *';
        panelSaveHint.textContent = customHint || 'Tens canvis pendents. Prem Guardar per aplicar-los a Clickedu.';
        panelSaveHint.style.color = '#1f2d3d';
        panelSaveHint.style.fontWeight = 'bold';
      } else {
        panelSaveBtn.textContent = 'Guardar';
        panelSaveHint.textContent = customHint || 'Desa els canvis del qüestionari i aplica la ponderació.';
        panelSaveHint.style.color = '#52667a';
        panelSaveHint.style.fontWeight = 'normal';
      }
    }

    function getCurrentStudentQuestionCount() {
      if (limitQCheckbox.checked) {
        const limitVal = parseInt(limitNumInput.value, 10);
        if (Number.isInteger(limitVal) && limitVal > 0) return limitVal;
      }
      if (lastImportedQuestionCount && lastImportedQuestionCount > 0) {
        return lastImportedQuestionCount;
      }
      const domCount = parseInt($('#num_preguntes').val(), 10) || $('[id^="v_nom_pregunta_"]').length;
      return domCount > 0 ? domCount : 1;
    }

    function updateWeightPreview() {
      if (!weightCheckbox.checked) {
        weightPreviewEl.textContent = '';
        return;
      }
      try {
        const n = getCurrentStudentQuestionCount();
        const c10 = parseWeightNumber(weightCorrectInput.value, 'Correcta', 1);
        const b10 = parseWeightNumber(weightBlankInput.value, 'En blanc', 0);
        const w10 = parseWeightNumber(weightWrongInput.value, 'Error', 0);
        const cReal = scaleBase10ToQuestionValue(c10, n);
        const bReal = scaleBase10ToQuestionValue(b10, n);
        const wReal = scaleBase10ToQuestionValue(w10, n);
        weightPreviewEl.textContent = `→ Valor per pregunta (${n} preg.): `;
        weightPreviewEl.appendChild(buildColoredWeightSummary(cReal, bReal, wReal));
      } catch (_) {
        weightPreviewEl.textContent = '';
      }
    }

    // Si venim de desar una importació amb ponderació pendent, l'apliquem automàticament ara
    const pendingWeight = readPendingWeighting(idEina);
    if (pendingWeight) {
      writePendingWeighting(idEina, null);
      const totalDomQuestions = parseInt($('#num_preguntes').val(), 10) || $('[id^="v_nom_pregunta_"]').length || 1;
      applyWeightingOnServer(assig, idEina, totalDomQuestions, pendingWeight)
        .then(() => {
          setStatus(
            `Preguntes desades i ponderació aplicada automàticament (base 10 → ${pendingWeight.studentQuestions} preg.: encert ${pendingWeight.correct}, blanc ${pendingWeight.blank}, error ${pendingWeight.wrong}).`,
            'ok'
          );
        })
        .catch((err) => {
          setStatus(
            `Preguntes desades, però hi ha hagut un error aplicant la ponderació automàtica: ${err.message}`,
            'err'
          );
        });
    }

    // Mostrem o amaguem les instruccions en passar el cursor o fer clic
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

    function renderAccumulatedImages() {
      const files = Array.from(accumulatedImages.values());
      if (files.length === 0) {
        imgListEl.textContent =
          "Cap imatge addicional seleccionada (pots afegir-ne més d'una vegada i s'aniran sumant).";
        clearImgsBtn.style.display = 'none';
      } else {
        const names = files.map((f) => f.name).join(', ');
        imgListEl.textContent = `Imatges preparades (${files.length}): ${names}`;
        clearImgsBtn.style.display = 'inline-block';
      }
    }

    imgInput.addEventListener('change', () => {
      const selected = Array.from(imgInput.files || []);
      for (const f of selected) {
        accumulatedImages.set(f.name.toLowerCase(), f);
      }
      imgInput.value = '';
      renderAccumulatedImages();
    });

    clearImgsBtn.addEventListener('click', () => {
      accumulatedImages.clear();
      imgInput.value = '';
      renderAccumulatedImages();
    });

    // Sincronitzem l'estat inicial dels checkboxes amb els camps ocults/reals del formulari de Clickedu
    randQCheckbox.checked = $('#ind_aleatori').is(':checked');
    randACheckbox.checked = $('#ind_aleatori_respostes').is(':checked');
    const initialMaxQ = parseInt($('#num_max_preguntes').val(), 10);
    if (Number.isInteger(initialMaxQ) && initialMaxQ > 0) {
      limitQCheckbox.checked = true;
      limitNumInput.disabled = false;
      limitNumInput.style.background = '#ffffff';
      limitNumInput.value = String(initialMaxQ);
    }

    randQCheckbox.addEventListener('change', () => {
      setClickeduCheckbox($, '#ind_aleatori', randQCheckbox.checked);
      markDirty(true);
    });

    randACheckbox.addEventListener('change', () => {
      setClickeduCheckbox($, '#ind_aleatori_respostes', randACheckbox.checked);
      markDirty(true);
    });

    limitQCheckbox.addEventListener('change', () => {
      limitNumInput.disabled = !limitQCheckbox.checked;
      limitNumInput.style.background = limitQCheckbox.checked ? '#ffffff' : '#f2f5f8';
      if (!limitQCheckbox.checked) {
        limitNumInput.value = '';
        $('#num_max_preguntes').val('');
      } else {
        limitNumInput.focus();
      }
      updateWeightPreview();
      markDirty(true);
    });

    limitNumInput.addEventListener('input', () => {
      if (limitQCheckbox.checked) {
        $('#num_max_preguntes').val(limitNumInput.value.trim());
      }
      updateWeightPreview();
      markDirty(true);
    });

    weightCheckbox.addEventListener('change', () => {
      const enabled = weightCheckbox.checked;
      [weightCorrectInput, weightBlankInput, weightWrongInput].forEach((inp) => {
        inp.disabled = !enabled;
        inp.style.background = enabled ? '#ffffff' : '#f2f5f8';
      });
      if (!enabled) {
        writePendingWeighting(idEina, null);
      }
      updateWeightPreview();
      markDirty(true);
    });

    [weightCorrectInput, weightBlankInput, weightWrongInput].forEach((inp) => {
      inp.addEventListener('input', () => {
        updateWeightPreview();
        markDirty(true);
      });
    });

    function buildWeightingPayload(studentQuestionCount) {
      if (!weightCheckbox.checked) return null;
      const c10 = parseWeightNumber(weightCorrectInput.value, 'Correcta', 1);
      const b10 = parseWeightNumber(weightBlankInput.value, 'En blanc', 0);
      const w10 = parseWeightNumber(weightWrongInput.value, 'Error', 0);
      return {
        correct: scaleBase10ToQuestionValue(c10, studentQuestionCount),
        blank: scaleBase10ToQuestionValue(b10, studentQuestionCount),
        wrong: scaleBase10ToQuestionValue(w10, studentQuestionCount),
        studentQuestions: studentQuestionCount
      };
    }

    function setStatus(message, type) {
      const colors = {
        info: '#1f4e78',
        ok: '#1b5e20',
        warn: '#8a5300',
        err: '#a61d24'
      };
      statusEl.style.color = colors[type] || '#22303c';
      statusEl.textContent = message;
    }

    function setBusy(busy) {
      runBtn.disabled = busy;
      exportBtn.disabled = busy;
      clearBtn.disabled = busy;
      sampleBtn.disabled = busy;
      panelSaveBtn.disabled = busy;
      runBtn.style.opacity = busy ? '0.65' : '1';
      exportBtn.style.opacity = busy ? '0.65' : '1';
      clearBtn.style.opacity = busy ? '0.65' : '1';
      panelSaveBtn.style.opacity = busy ? '0.65' : '1';
    }

    sampleBtn.addEventListener('click', downloadSampleCsv);

    exportBtn.addEventListener('click', () => {
      try {
        const questions = collectQuestionsFromDom($);
        if (questions.length === 0) {
          setStatus('No hi ha cap pregunta omplerta al formulari per exportar.', 'warn');
          return;
        }
        const csvContent = serializeQuestionsToCsv(questions);
        const rawTitle =
          $('input[name="v_nom"], input[name="titol"], #v_nom').val() ||
          $('.titol_pagina, h1, h2').first().text() ||
          'test-clickedu';
        const slug =
          rawTitle
            .trim()
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'test-clickedu';

        downloadCsvText(csvContent, `${slug}.csv`);
        setStatus(`S'han exportat ${questions.length} preguntes a "${slug}.csv".`, 'ok');
      } catch (err) {
        setStatus(`Error en exportar: ${err.message}`, 'err');
      }
    });

    clearBtn.addEventListener('click', async () => {
      if (!window.confirm('Vols buidar totes les preguntes del formulari? (No es desarà fins que premis Guardar)')) {
        return;
      }

      if (!idEina) {
        setStatus("No s'ha pogut detectar l'identificador de l'eina (id_eina).", 'err');
        return;
      }

      setBusy(true);
      setStatus('Buidant totes les preguntes del formulari...', 'info');

      try {
        await clearAllQuestions($, idEina);
        lastImportedQuestionCount = 0;
        writePendingWeighting(idEina, null);
        updateWeightPreview();
        markDirty(true, 'Preguntes buidades. Prem Guardar per confirmar l’esborrat a Clickedu.');
        setStatus(
          "Formulari buidat (1 bloc buit marcat per esborrar). Prem 'Guardar' quan vulguis confirmar els canvis.",
          'ok'
        );
      } catch (err) {
        setStatus(`Error en esborrar les preguntes: ${err.message}`, 'err');
      } finally {
        setBusy(false);
      }
    });

    runBtn.addEventListener('click', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        setStatus('Selecciona primer un fitxer .csv o .zip.', 'warn');
        return;
      }

      if (!idEina) {
        setStatus("No s'ha pogut detectar l'identificador de l'eina (id_eina).", 'err');
        return;
      }

      if (limitQCheckbox.checked) {
        const limitVal = parseInt(limitNumInput.value, 10);
        if (!Number.isInteger(limitVal) || limitVal < 1) {
          setStatus('Indica un nombre enter vàlid (>= 1) a "Limitar preguntes a fer".', 'warn');
          limitNumInput.focus();
          return;
        }
      }

      setBusy(true);
      setStatus('Processant fitxer...', 'info');

      try {
        let csvText = '';
        const imageLookup = new Map(accumulatedImages);

        if (/\.zip$/i.test(file.name)) {
          const extracted = await extractZipPackage(file);
          csvText = extracted.csvText;
          for (const imgFile of extracted.imageFiles) {
            if (!imageLookup.has(imgFile.name.toLowerCase())) {
              imageLookup.set(imgFile.name.toLowerCase(), imgFile);
            }
          }
        } else {
          csvText = await readCsvFileText(file);
        }

        const { questions, warnings } = buildQuestionsFromCsv(csvText);

        let studentQuestionCount = questions.length;
        if (limitQCheckbox.checked) {
          const limitVal = parseInt(limitNumInput.value, 10);
          if (limitVal > questions.length) {
            throw new Error(
              `El límit de preguntes a fer (${limitVal}) no pot superar el total de preguntes importades (${questions.length}).`
            );
          }
          studentQuestionCount = limitVal;
        }

        const weightingPayload = buildWeightingPayload(studentQuestionCount);

        setStatus(`Generant estructura per a ${questions.length} preguntes...`, 'info');
        await ajaxSetQuestionCount($, idEina, questions.length);

        let attachedImages = 0;
        const missingImages = [];

        for (let i = 0; i < questions.length; i++) {
          setStatus(`Omplint pregunta ${i + 1} de ${questions.length}...`, 'info');
          const imgStatus = await populateQuestion($, idEina, i, questions[i], imageLookup);
          if (imgStatus === 'attached') {
            attachedImages++;
          } else if (imgStatus === 'missing') {
            missingImages.push(`P${i + 1} (${questions[i].imageName})`);
          }
        }

        // Apliquem les opcions de configuració del test
        setClickeduCheckbox($, '#ind_aleatori', randQCheckbox.checked);
        setClickeduCheckbox($, '#ind_aleatori_respostes', randACheckbox.checked);
        if (limitQCheckbox.checked) {
          $('#num_max_preguntes').val(String(parseInt(limitNumInput.value, 10)));
        } else {
          $('#num_max_preguntes').val('');
        }

        lastImportedQuestionCount = questions.length;
        updateWeightPreview();

        // Guardem la ponderació pendent per aplicar-la just després que l'usuari premi Guardar
        writePendingWeighting(idEina, weightingPayload);

        const summaryParts = [`S'han carregat ${questions.length} preguntes al formulari.`];
        if (attachedImages > 0) {
          summaryParts.push(`Imatges adjuntades: ${attachedImages}.`);
        }
        if (weightingPayload) {
          summaryParts.push(
            `Ponderació preparada (base 10 → ${studentQuestionCount} preg.: encert ${weightingPayload.correct}, blanc ${weightingPayload.blank}, error ${weightingPayload.wrong}).`
          );
        }
        if (missingImages.length > 0) {
          summaryParts.push(`Imatges no trobades: ${missingImages.join(', ')}.`);
        }
        if (warnings.length > 0) {
          summaryParts.push(`Avisos: ${warnings.join(' | ')}`);
        }
        summaryParts.push("Revisa el resultat i prem 'Guardar' quan estigui llest.");

        const hasIssues = missingImages.length > 0 || warnings.length > 0;
        markDirty(true);
        setStatus(summaryParts.join(' '), hasIssues ? 'warn' : 'ok');
      } catch (err) {
        setStatus(`Error: ${err.message}`, 'err');
      } finally {
        setBusy(false);
      }
    });

    // Sincronitzem la ponderació abans d'enviar el formulari (tant si es prem el botó del panell com el de baix)
    form.addEventListener('submit', (e) => {
      if (isSubmittingWithWeight) return;
      try {
        const studentCount = getCurrentStudentQuestionCount();
        const payload = buildWeightingPayload(studentCount);
        writePendingWeighting(idEina, payload);
      } catch (err) {
        e.preventDefault();
        setStatus(`Error a la ponderació: ${err.message}`, 'err');
      }
    });

    panelSaveBtn.addEventListener('click', () => {
      try {
        const studentCount = getCurrentStudentQuestionCount();
        const payload = buildWeightingPayload(studentCount);
        writePendingWeighting(idEina, payload);
        isSubmittingWithWeight = true;
        triggerFormSave(form);
      } catch (err) {
        setStatus(`Error a la ponderació: ${err.message}`, 'err');
      }
    });
  }

  /**
   * Afegeix una calculadora ràpida "Nota sobre 10" a la pestanya oficial de Ponderar preguntes (#form_preguntes).
   */
  function mountWeightingTabHelper() {
    const weightForm = document.querySelector(WEIGHT_FORM_SELECTOR);
    if (!weightForm || document.getElementById('ce-weight-tab-helper')) return;

    const $ = window.jQuery;
    if (!$) return;

    const correctInput = weightForm.querySelector('#valor_encertada, input[name="valor_encertada"]');
    const wrongInput = weightForm.querySelector('#valor_fallida, input[name="valor_fallida"]');
    const blankInput = weightForm.querySelector('#valor_blanc, input[name="valor_blanc"]');
    if (!correctInput || !wrongInput || !blankInput) return;

    const totalInput = weightForm.querySelector('#total_preguntes, input[name="total_preguntes"]');
    const detectedQuestions = totalInput ? (parseInt(totalInput.value, 10) || 0) + 1 : 10;

    const box = document.createElement('div');
    box.id = 'ce-weight-tab-helper';
    box.style.cssText = [
      'margin: 10px 0 14px 0',
      'padding: 10px 14px',
      'border: 1px solid #c5d4e3',
      'border-radius: 6px',
      'background: #f5f9fc',
      'font-family: Arial, Helvetica, sans-serif',
      'font-size: 13px',
      'color: #22303c',
      'display: flex',
      'align-items: center',
      'gap: 10px',
      'flex-wrap: wrap'
    ].join(';');

    box.innerHTML = `
      <strong style="color:#152536;">Calculadora ràpida sobre 10:</strong>
      <label style="display:inline-flex; align-items:center; gap:4px;">
        <span>Preguntes alumne:</span>
        <input type="number" id="ce-wt-count" min="1" step="1" value="${detectedQuestions}" style="width:56px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px;" />
      </label>
      <label style="display:inline-flex; align-items:center; gap:4px;">
        <span style="color:#1b5e20; font-weight:bold;">Encert (base 10):</span>
        <input type="text" id="ce-wt-c10" value="1" style="width:50px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; text-align:right;" />
      </label>
      <label style="display:inline-flex; align-items:center; gap:4px;">
        <span>Blanc:</span>
        <input type="text" id="ce-wt-b10" value="0" style="width:50px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; text-align:right;" />
      </label>
      <label style="display:inline-flex; align-items:center; gap:4px;">
        <span style="color:#b71c1c; font-weight:bold;">Error:</span>
        <input type="text" id="ce-wt-w10" value="0" placeholder="-0.25" style="width:54px; padding:2px 5px; font-size:12px; border:1px solid #b8c7d6; border-radius:3px; text-align:right;" />
      </label>
      <button type="button" id="ce-wt-apply" style="padding:5px 10px; font-size:12px; font-weight:bold; cursor:pointer; background:#1d6fa5; color:#fff; border:1px solid #155682; border-radius:4px;">Omplir caselles</button>
      <span id="ce-wt-msg" style="font-size:12px;"></span>
    `;

    weightForm.insertBefore(box, weightForm.firstChild);

    const countEl = box.querySelector('#ce-wt-count');
    const c10El = box.querySelector('#ce-wt-c10');
    const b10El = box.querySelector('#ce-wt-b10');
    const w10El = box.querySelector('#ce-wt-w10');
    const applyBtn = box.querySelector('#ce-wt-apply');
    const msgEl = box.querySelector('#ce-wt-msg');

    applyBtn.addEventListener('click', () => {
      try {
        const n = parseInt(countEl.value, 10);
        if (!Number.isInteger(n) || n < 1) {
          throw new Error('El nombre de preguntes ha de ser >= 1.');
        }
        const cReal = scaleBase10ToQuestionValue(parseWeightNumber(c10El.value, 'Encert', 1), n);
        const bReal = scaleBase10ToQuestionValue(parseWeightNumber(b10El.value, 'Blanc', 0), n);
        const wReal = scaleBase10ToQuestionValue(parseWeightNumber(w10El.value, 'Error', 0), n);

        const customRadio = weightForm.querySelector('#personalitzada, input[name="tipusPonderacio"][value="personalitzada"]');
        if (customRadio && !customRadio.checked) {
          customRadio.click();
        }

        correctInput.value = cReal;
        blankInput.value = bReal;
        wrongInput.value = wReal;
        [correctInput, blankInput, wrongInput].forEach((el) => {
          el.dispatchEvent(new Event('change', { bubbles: true }));
        });

        msgEl.style.color = '#1b5e20';
        msgEl.textContent = 'Caselles omplertes (';
        msgEl.appendChild(buildColoredWeightSummary(cReal, bReal, wReal));
        msgEl.appendChild(document.createTextNode('). Prem Guardar a baix.'));
      } catch (err) {
        msgEl.style.color = '#a61d24';
        msgEl.textContent = err.message;
      }
    });
  }

  function init() {
    mountImporterPanel();
    mountWeightingTabHelper();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
