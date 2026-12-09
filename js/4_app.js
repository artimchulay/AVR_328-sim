
/* ==========================================================================
   4_app.js - Интерфейс, редактор кода, темы, дамп памяти, Watch и запуск
   ========================================================================== */

let currentLang = 'asm';
let currentFontSize = 14;
let appZoom = parseFloat(localStorage.getItem('avr_app_zoom')) || 1.0;
let cachedUserCCode = '';
const PANEL_LIST = ['editor', 'board', 'analyzer', 'cpu', 'tools'];

const activePanels = {
    editor: true,
    board: true,
    analyzer: true,
    cpu: true,
    tools: false
};

let panelWeights = (function() {
    try { return JSON.parse(localStorage.getItem('avr_panel_weights')) || {}; }
    catch (e) { return {}; }
})();

const lastUiR = new Uint8Array(32);
const regChangedMarks = new Uint8Array(32);
const regCellEls = new Array(32);
const regHexEls = new Array(32);
const regDecEls = new Array(32);
let forceUiRefresh = true;
let lastUiSregByte = -1;
let lastUiPointers = '';
let lastWatchHash = '';
let currentGhostSuggestion = '';
let inspectorNeedsRebuild = true;
let lastInspectorPc = -1;
let lastActivePcLine = -1;

const KNOWN_OPS = new Set([
    'ldi','mov','movw','add','adc','sub','subi','sbc','sbci','inc','dec','lsl','lsr','asr','rol','ror','swap',
    'neg','com','and','andi','or','ori','eor','tst','clr','ser','cpi','cp','cpc','cpse','sbrs','sbrc','sbr','cbr',
    'sec','clc','sez','clz','sen','cln','sev','clv','ses','cls','seh','clh','set','clt',
    'bst','bld','sbi','cbi','sbis','sbic','lpm','mul','muls',
    'adiw','sbiw','st','ld','sts','lds','push','pop','jmp','rjmp','breq','brne','brcs','brcc',
    'brlo','brsh','brmi','brpl','brge','brlt','brhs','brhc','brts','brtc','brvs','brvc',
    'call','ret','reti','sei','cli','in','out','break','nop','mulsu','rcall','brls','brhi','sleep','wdr'
]);

const COMMON_REGISTERS = [
    'PORTB', 'PORTC', 'PORTD', 'DDRB', 'DDRC', 'DDRD', 'PINB', 'PINC', 'PIND',
    'ACSR', 'ADMUX', 'ADCSRA', 'ADCSRB', 'ADCH', 'ADCL', 'DIDR0', 'DIDR1',
    'UDR0', 'UCSR0A', 'UCSR0B', 'UCSR0C', 'UBRR0L', 'UBRR0H',
    'EICRA', 'EIMSK', 'EIFR', 'PCICR', 'PCIFR', 'PCMSK0', 'PCMSK1', 'PCMSK2',
    'SREG', 'SPL', 'SPH'
];

const DICT_C = [
    '#define F_CPU 16000000UL', '#include <avr/io.h>', '#include <util/delay.h>', '#include <avr/interrupt.h>',
    'int main(void)', 'void', 'unsigned char', 'uint8_t', 'uint16_t', 'uint32_t', 'int', 'char', 'volatile',
    'while (1)', 'while', 'if', 'else', 'for', 'return', 'break', '_delay_ms(50);', 'sei();', 'cli();',
    'ISR(INT0_vect)', 'ISR(INT1_vect)', 'ISR(USART_RX_vect)', 'ISR(USART_TX_vect)',
    'TXEN0', 'RXEN0', 'RXCIE0', 'TXCIE0', 'UDRIE0', 'UCSZ00', 'UCSZ01', 'PB5', 'PD2',
    ...COMMON_REGISTERS
];

const DICT_ASM = [
    '.include "m328pdef.inc"', '.org 0x0000', '.org 0x0002', '.org 0x0024', '.cseg', '.db',
    'ldi', 'mov', 'add', 'adc', 'sub', 'subi', 'rjmp', 'jmp', 'call', 'ret', 'reti',
    'in', 'out', 'sts', 'lds', 'lpm', 'bst', 'brtc', 'brts', 'cpi', 'breq', 'brne',
    'sbrc', 'sbrs', 'sbic', 'sbis', 'sbi', 'cbi', 'muls', 'mulsu', 'rcall', 'sbr', 'cbr',
    'brge', 'brlt', 'brvs', 'brvc', 'brhs', 'brhc', 'brls', 'brhi', 'adiw', 'sbiw', 'sleep', 'wdr',
    'sei', 'cli', 'nop', 'break', 'low(Msg<<1)', 'high(Msg<<1)',
    ...COMMON_REGISTERS
];

/* --- Темы, зум и макет --- */
function toggleTheme() {
    const isLight = document.body.classList.toggle('theme-light');
    try { localStorage.setItem('avr_theme', isLight ? 'light' : 'dark'); } catch (e) {}
    const txt = document.getElementById('btnThemeText');
    if (txt) txt.textContent = isLight ? 'Темная' : 'Светлая';
    drawLogicAnalyzer();
}

function applyAppZoom() {
    document.documentElement.style.setProperty('--app-zoom', appZoom);
    const zVal = document.getElementById('zoomVal');
    if (zVal) zVal.textContent = Math.round(appZoom * 100) + '%';
    try { localStorage.setItem('avr_app_zoom', appZoom); } catch(e) {}
    applyPanelWeights();
    requestAnimationFrame(() => setTimeout(resizeAnalyzerCanvas, 50));
}

function changeAppZoom(delta) {
    appZoom = Math.min(1.5, Math.max(0.6, Math.round((appZoom + delta) * 10) / 10));
    applyAppZoom();
}

function resetAppZoom() { appZoom = 1.0; applyAppZoom(); }

function applyPanelWeights() {
    const isMobile = window.innerWidth <= 900;
    PANEL_LIST.forEach(name => {
        const p = document.getElementById('panel_' + name);
        if (!p) return;
        if (isMobile) p.style.flex = '';
        else {
            const w = panelWeights[name] || 1;
            p.style.flex = w + ' 1 0';
        }
    });
}

function savePanelWeights() {
    try { localStorage.setItem('avr_panel_weights', JSON.stringify(panelWeights)); } catch(e) {}
}

function syncPanelResizers() {
    const track = document.getElementById('panelsTrack');
    if (!track) return;
    track.querySelectorAll('.panel-resizer').forEach(r => r.remove());
    if (window.innerWidth <= 900) { applyPanelWeights(); return; }

    const visiblePanels = Array.from(track.querySelectorAll('.slide-panel'))
        .filter(p => !p.classList.contains('panel-hidden'));

    for (let i = 0; i < visiblePanels.length - 1; i++) {
        const leftPanel = visiblePanels[i];
        const rightPanel = visiblePanels[i + 1];
        const resizer = document.createElement('div');
        resizer.className = 'panel-resizer';
        resizer.title = 'Потяните для изменения ширины (двойной клик — сбросить)';

        resizer.addEventListener('dblclick', () => {
            PANEL_LIST.forEach(name => { panelWeights[name] = 1; });
            applyPanelWeights();
            savePanelWeights();
            resizeAnalyzerCanvas();
        });

        resizer.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            resizer.classList.add('active');
            resizer.setPointerCapture(e.pointerId);

            const leftId = leftPanel.getAttribute('data-panel-id');
            const rightId = rightPanel.getAttribute('data-panel-id');
            const startX = e.clientX;
            const leftStartW = leftPanel.getBoundingClientRect().width;
            const rightStartW = rightPanel.getBoundingClientRect().width;
            const totalW = leftStartW + rightStartW;
            const minW = Math.min(230 * appZoom, totalW * 0.4);

            const wLeft0 = panelWeights[leftId] || 1;
            const wRight0 = panelWeights[rightId] || 1;
            const totalWeight = wLeft0 + wRight0;
            let rafId = null;

            const onMove = (ev) => {
                const dx = ev.clientX - startX;
                const newLeftW = Math.min(totalW - minW, Math.max(minW, leftStartW + dx));
                const ratio = newLeftW / totalW;
                panelWeights[leftId] = Math.max(0.2, totalWeight * ratio);
                panelWeights[rightId] = Math.max(0.2, totalWeight * (1 - ratio));

                leftPanel.style.flex = panelWeights[leftId] + ' 1 0';
                rightPanel.style.flex = panelWeights[rightId] + ' 1 0';

                if (!rafId) {
                    rafId = requestAnimationFrame(() => {
                        rafId = null;
                        resizeAnalyzerCanvas();
                    });
                }
            };

            const onUp = () => {
                resizer.classList.remove('active');
                resizer.removeEventListener('pointermove', onMove);
                resizer.removeEventListener('pointerup', onUp);
                resizer.removeEventListener('pointercancel', onUp);
                savePanelWeights();
                resizeAnalyzerCanvas();
            };

            resizer.addEventListener('pointermove', onMove);
            resizer.addEventListener('pointerup', onUp);
            resizer.addEventListener('pointercancel', onUp);
        });

        leftPanel.insertAdjacentElement('afterend', resizer);
    }
    applyPanelWeights();
}

function togglePanel(panelName) {
    const isMobile = window.innerWidth <= 900;
    if (isMobile) {
        PANEL_LIST.forEach(name => {
            activePanels[name] = (name === panelName);
            document.getElementById('panel_' + name)?.classList.toggle('panel-hidden', name !== panelName);
            document.getElementById('tabBtn_' + name)?.classList.toggle('active', name === panelName);
        });
    } else {
        const activeCount = Object.values(activePanels).filter(Boolean).length;
        if (activePanels[panelName] && activeCount <= 1) return;
        activePanels[panelName] = !activePanels[panelName];
        document.getElementById('panel_' + panelName)?.classList.toggle('panel-hidden', !activePanels[panelName]);
        document.getElementById('tabBtn_' + panelName)?.classList.toggle('active', activePanels[panelName]);
    }
    syncPanelResizers();
    if (activePanels[panelName]) {
        forceUiRefresh = true;
        updateUI();
        if (panelName === 'analyzer') setTimeout(resizeAnalyzerCanvas, 40);
    }
}

function changeFontSize(delta) {
    currentFontSize = Math.min(24, Math.max(10, currentFontSize + delta));
    const newLineHeight = Math.round(currentFontSize * 1.55);
    document.documentElement.style.setProperty('--code-font-size', currentFontSize + 'px');
    document.documentElement.style.setProperty('--line-height', newLineHeight + 'px');
    document.getElementById('fontSizeVal').textContent = currentFontSize + 'px';
    renderGutter();
}

function switchBoardBottomTab(tab) {
    const isUart = (tab === 'uart');
    document.getElementById('btnTabUart')?.classList.toggle('active', isUart);
    document.getElementById('btnTabExtraPins')?.classList.toggle('active', !isUart);
    const uCon = document.getElementById('viewUartConsole');
    const ePin = document.getElementById('viewExtraPins');
    if (uCon) uCon.style.display = isUart ? 'block' : 'none';
    if (ePin) ePin.style.display = isUart ? 'none' : 'block';
    if (!isUart) renderExtraPins();
}

function toggleCardCollapse(cardId) {
    const card = document.getElementById(cardId);
    const icon = document.getElementById(cardId + '_icon');
    if (!card) return;
    const isCollapsed = card.classList.toggle('collapsed');
    if (icon) icon.textContent = isCollapsed ? '▼' : '▲';
}

function toggleCardFullscreen(cardId) {
    const card = document.getElementById(cardId);
    const panel = document.getElementById('panel_tools');
    const btn = document.getElementById('btnMax_' + cardId);
    if (!card || !panel) return;

    if (card.classList.contains('collapsed')) toggleCardCollapse(cardId);
    const isFullscreen = card.classList.toggle('card-fullscreen-mode');
    panel.classList.toggle('has-maximized-card', isFullscreen);
    if (btn) {
        btn.textContent = isFullscreen ? '🗗' : '↕';
        btn.title = isFullscreen ? 'Вернуть прежний размер' : 'Развернуть на всю колонку';
    }
}

/* --- Drag and Drop панелей --- */
function initDragAndDrop() {
    const track = document.getElementById('panelsTrack');
    if (!track) return;
    try {
        const savedOrder = JSON.parse(localStorage.getItem('avr_panel_order'));
        if (Array.isArray(savedOrder) && savedOrder.length === PANEL_LIST.length) {
            savedOrder.forEach(id => {
                const p = document.getElementById('panel_' + id);
                if (p) track.appendChild(p);
            });
        }
    } catch(e) {}

    let draggedPanel = null;
    document.querySelectorAll('.slide-panel').forEach(panel => {
        const header = panel.querySelector('.slide-header');
        if (!header) return;

        header.addEventListener('dragstart', (e) => {
            draggedPanel = panel;
            panel.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', panel.id);
        });

        header.addEventListener('dragend', () => {
            panel.classList.remove('dragging');
            document.querySelectorAll('.slide-panel').forEach(p => p.classList.remove('drag-over'));
            draggedPanel = null;
            savePanelOrder();
            syncPanelResizers();
            setTimeout(resizeAnalyzerCanvas, 40);
        });

        panel.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (!draggedPanel || draggedPanel === panel) return;
            e.dataTransfer.dropEffect = 'move';
            panel.classList.add('drag-over');
        });

        panel.addEventListener('dragleave', () => panel.classList.remove('drag-over'));

        panel.addEventListener('drop', (e) => {
            e.preventDefault();
            panel.classList.remove('drag-over');
            if (!draggedPanel || draggedPanel === panel) return;

            const children = Array.from(track.children);
            const draggedIdx = children.indexOf(draggedPanel);
            const targetIdx = children.indexOf(panel);

            if (draggedIdx < targetIdx) track.insertBefore(draggedPanel, panel.nextSibling);
            else track.insertBefore(draggedPanel, panel);

            savePanelOrder();
            syncPanelResizers();
            setTimeout(resizeAnalyzerCanvas, 40);
        });
    });
}

function savePanelOrder() {
    const track = document.getElementById('panelsTrack');
    if (!track) return;
    const order = Array.from(track.children).map(el => el.getAttribute('data-panel-id')).filter(Boolean);
    try { localStorage.setItem('avr_panel_order', JSON.stringify(order)); } catch(e) {}
}

/* --- Подсветка и гуттер редактора --- */
function escapeHtml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightCode(rawText) {
    if (!rawText) return '';
    rawText = rawText.replace(/\r/g, '');
    const lines = rawText.split('\n');

    if (currentLang === 'c') {
        let inBlockComment = false;
        const highlightCCodeSegment = (seg) => escapeHtml(seg)
            .replace(/\b(unsigned\s+char|uint8_t|int8_t|uint16_t|int16_t|uint32_t|int|char|void)\b/g, '<span class="syn-type">$1</span>')
            .replace(/\b(while|for|if|else|return|break|ISR)\b/g, '<span class="syn-kw">$1</span>')
            .replace(/(#define|#include)/g, '<span class="syn-dir">$1</span>')
            .replace(/\b(DDR[BCD]|PORT[BCD]|PIN[BCD]|ACSR|ADMUX|ADCSRA|ADCH|ADCL|UDR0|EICRA|EIMSK|PCICR|PCMSK[0-2]|UCSR0[ABC]|UBRR0[LH]|_delay_ms)\b/g, '<span class="syn-op">$1</span>')
            .replace(/\b(\$[0-9a-fA-F]+|0x[0-9a-fA-F]+|0b[01]+|-?\d+)\b/g, '<span class="syn-num">$1</span>');

        return lines.map(line => {
            let result = '', pos = 0;
            while (pos < line.length) {
                if (inBlockComment) {
                    const endIdx = line.indexOf('*/', pos);
                    if (endIdx === -1) {
                        result += '<span class="syn-com">' + escapeHtml(line.substring(pos)) + '</span>';
                        pos = line.length;
                    } else {
                        result += '<span class="syn-com">' + escapeHtml(line.substring(pos, endIdx + 2)) + '</span>';
                        inBlockComment = false;
                        pos = endIdx + 2;
                    }
                } else {
                    const cIdx = line.indexOf('//', pos);
                    const bIdx = line.indexOf('/*', pos);
                    if (cIdx !== -1 && (bIdx === -1 || cIdx < bIdx)) {
                        result += highlightCCodeSegment(line.substring(pos, cIdx));
                        result += '<span class="syn-com">' + escapeHtml(line.substring(cIdx)) + '</span>';
                        pos = line.length;
                    } else if (bIdx !== -1) {
                        result += highlightCCodeSegment(line.substring(pos, bIdx));
                        const endIdx = line.indexOf('*/', bIdx + 2);
                        if (endIdx === -1) {
                            result += '<span class="syn-com">' + escapeHtml(line.substring(bIdx)) + '</span>';
                            inBlockComment = true;
                            pos = line.length;
                        } else {
                            result += '<span class="syn-com">' + escapeHtml(line.substring(bIdx, endIdx + 2)) + '</span>';
                            pos = endIdx + 2;
                        }
                    } else {
                        result += highlightCCodeSegment(line.substring(pos));
                        pos = line.length;
                    }
                }
            }
            return result;
        }).join('\n');
    }

    return lines.map(line => {
        let codePart = line, comment = '';
        const semi = line.indexOf(';');
        const slash = line.indexOf('//');
        let idx = -1;
        if (semi !== -1 && slash !== -1) idx = Math.min(semi, slash);
        else if (semi !== -1) idx = semi;
        else if (slash !== -1) idx = slash;

        if (idx !== -1) {
            codePart = line.substring(0, idx);
            comment = line.substring(idx);
        }

        let p = escapeHtml(codePart)
            .replace(/^(\s*)([a-zA-Z0-9_]+:)/g, '$1<span class="syn-lbl">$2</span>')
            .replace(/(\.[a-zA-Z0-9_]+)/g, '<span class="syn-dir">$1</span>')
            .replace(/\b(\$[0-9a-fA-F]+|0x[0-9a-fA-F]+|0b[01]+|-?\d+)\b/g, '<span class="syn-num">$1</span>');

        p = p.replace(/\b([a-zA-Z]+)\b/g, (m) => KNOWN_OPS.has(m.toLowerCase()) ? '<span class="syn-op">' + m + '</span>' : m);
        return p + (comment ? '<span class="syn-com">' + escapeHtml(comment) + '</span>' : '');
    }).join('\n');
}

function updateSyntax() {
    const code = document.getElementById('asmCode').value;
    document.getElementById('highlightingContent').innerHTML = highlightCode(code) + '\n';
    validateSourceCode(code, currentLang);
    renderGutter();
}

function switchLanguageTab(lang) {
    const txtArea = document.getElementById('asmCode');
    if (currentLang === 'c' && lang !== 'c') cachedUserCCode = txtArea.value;
    currentLang = lang;
    document.getElementById('btnLangAsm')?.classList.toggle('active', lang === 'asm');
    document.getElementById('btnLangC')?.classList.toggle('active', lang === 'c');
    txtArea.readOnly = false;
    if (lang === 'c') {
        document.getElementById('editorTitle').textContent = '⚡ Редактор (C)';
        if (cachedUserCCode) txtArea.value = cachedUserCCode;
    } else {
        document.getElementById('editorTitle').textContent = '📝 Редактор (.asm)';
    }
    updateSyntax();
    cpuReset();
}

function toggleBreakpoint(lineNum) {
    if (cpu.breakpoints.has(lineNum)) cpu.breakpoints.delete(lineNum);
    else cpu.breakpoints.add(lineNum);
    renderGutter();
}

function setPcToLine(targetLine) {
    if (cpu.program.length === 0) parseProgram(document.getElementById('asmCode').value);
    if (cpu.program.length === 0) return;
    haltExecution();
    let targetIdx = -1;
    for (let i = 0; i < cpu.program.length; i++) {
        if (cpu.program[i]?.lineNum >= targetLine) { targetIdx = i; break; }
    }
    if (targetIdx === -1) targetIdx = cpu.program.length;
    cpu.pc = targetIdx;
    updateUI();
}

function updateGutterPcArrow() {
    const curLineNum = cpu.program[cpu.pc]?.lineNum || -1;
    if (curLineNum === lastActivePcLine) return;

    if (lastActivePcLine !== -1) {
        document.getElementById(`gutterRow_${lastActivePcLine}`)?.classList.remove('is-pc');
        const prevArrow = document.getElementById(`gutterArrow_${lastActivePcLine}`);
        if (prevArrow) prevArrow.textContent = '';
    }
    if (curLineNum !== -1) {
        document.getElementById(`gutterRow_${curLineNum}`)?.classList.add('is-pc');
        const curArrow = document.getElementById(`gutterArrow_${curLineNum}`);
        if (curArrow) curArrow.textContent = '▶';
    }
    lastActivePcLine = curLineNum;
}

function renderGutter() {
    const code = document.getElementById('asmCode').value;
    const curLineNum = cpu.program[cpu.pc]?.lineNum || -1;
    const gutter = document.getElementById('lineGutter');
    if (!gutter) return;

    const lines = code.split('\n');
    let html = '';
    for (let i = 1; i <= lines.length; i++) {
        const isCurrentPC = (i === curLineNum);
        const hasBp = cpu.breakpoints.has(i);
        const hasErr = cpu.syntaxErrors.has(i);
        const errTitle = hasErr ? ('Ошибка: ' + cpu.syntaxErrors.get(i)) : 'Клик: точка останова | Двойной клик: PC сюда';

        html += `<div class="gutter-row ${hasBp ? 'has-bp' : ''} ${hasErr ? 'has-error' : ''} ${isCurrentPC ? 'is-pc' : ''}" id="gutterRow_${i}"` +
                ` onclick="toggleBreakpoint(${i})" ondblclick="setPcToLine(${i})" title="${errTitle}">` +
                `<span class="bp-marker"></span>` +
                `<span class="pc-arrow" id="gutterArrow_${i}">${isCurrentPC ? '▶' : ''}</span>` +
                `<span class="gutter-num">${i}</span></div>`;
    }
    gutter.innerHTML = html;
    lastActivePcLine = curLineNum;
}

function clearEditor() {
    document.getElementById('asmCode').value = '';
    document.getElementById('hintBanner').style.display = 'none';
    cpu.breakpoints.clear();
    cpu.syntaxErrors.clear();
    cachedUserCCode = '';
    updateSyntax();
    cpuReset();
}

/* --- Ghost Text автодополнение --- */
function updateGhostAutocomplete() {
    const txtArea = document.getElementById('asmCode');
    const ghostOverlay = document.getElementById('ghostOverlay');
    const mobileBtn = document.getElementById('mobileTabBtn');
    if (!txtArea || !ghostOverlay) return;

    const cursor = txtArea.selectionStart;
    const textBefore = txtArea.value.substring(0, cursor);
    const currentLine = textBefore.split('\n').pop();
    const trimmedLine = currentLine.trimStart();
    const activeDict = (currentLang === 'c') ? DICT_C : DICT_ASM;
    let candidate = null, prefix = '';

    if (trimmedLine.startsWith('#') || trimmedLine.startsWith('.') || trimmedLine.startsWith('int m')) {
        candidate = activeDict.find(w => w.startsWith(trimmedLine) && w !== trimmedLine);
        if (candidate) prefix = trimmedLine;
    }

    if (!candidate) {
        const match = currentLine.match(/([.#a-zA-Z_0-9]+)$/);
        if (match && match[1].length >= 1) {
            prefix = match[1];
            candidate = activeDict.find(w => w.toLowerCase().startsWith(prefix.toLowerCase()) && w.toLowerCase() !== prefix.toLowerCase());
        }
    }

    if (candidate && prefix) {
        const suffix = candidate.substring(prefix.length);
        currentGhostSuggestion = suffix;
        const beforeWord = escapeHtml(txtArea.value.substring(0, cursor));
        const afterCursor = escapeHtml(txtArea.value.substring(cursor));
        ghostOverlay.innerHTML = beforeWord + '<span class="ghost-hint">' + escapeHtml(suffix) + '</span>' + afterCursor;
        if (mobileBtn) mobileBtn.textContent = '⇥ Tab: ' + candidate;
    } else {
        currentGhostSuggestion = '';
        ghostOverlay.innerHTML = '';
        if (mobileBtn) mobileBtn.textContent = '⇥ Tab';
    }
}

function applyGhostCompletion() {
    if (!currentGhostSuggestion) return;
    const txtArea = document.getElementById('asmCode');
    const start = txtArea.selectionStart;
    const end = txtArea.selectionEnd;

    txtArea.value = txtArea.value.substring(0, start) + currentGhostSuggestion + txtArea.value.substring(end);
    txtArea.selectionStart = txtArea.selectionEnd = start + currentGhostSuggestion.length;
    currentGhostSuggestion = '';
    document.getElementById('ghostOverlay').innerHTML = '';
    updateSyntax();
    cpuReset();
}

/* --- Регистры процессора, память и UI --- */
function initRegistersDom() {
    const rGrid = document.getElementById('registersGrid');
    if (!rGrid) return;
    let html = '';
    for (let i = 0; i < 32; i++) {
        html += `<div class="reg-cell" id="regCell_${i}"><span class="reg-name">R${i}</span><span class="reg-val-hex" id="regHex_${i}">0x00</span><span class="reg-val-dec" id="regDec_${i}">(0)</span></div>`;
    }
    rGrid.innerHTML = html;
    for (let i = 0; i < 32; i++) {
        regCellEls[i] = document.getElementById(`regCell_${i}`);
        regHexEls[i] = document.getElementById(`regHex_${i}`);
        regDecEls[i] = document.getElementById(`regDec_${i}`);
    }
}

function updateUI() {
    const cycleElem = document.getElementById('cycleCounter');
    if (cycleElem) cycleElem.textContent = 'Такты: ' + cpu.cycles;

    const btnBack = document.getElementById('btnStepBack');
    if (btnBack) btnBack.disabled = (cpuHistory.length === 0);

    const statusElem = document.getElementById('compilerStatus');
    if (statusElem) {
        if (cpu.error) {
            statusElem.textContent = '❌ ' + cpu.error;
            statusElem.parentElement.classList.add('has-error-text');
        } else {
            statusElem.textContent = 'Строка: ' + (cpu.program[cpu.pc]?.lineNum || 'END');
            statusElem.parentElement.classList.remove('has-error-text');
        }
    }

    if (activePanels.cpu) {
        const ptrKey = cpu.pc + ':' + cpu.sp + ':' + getPointerAddr('x') + ':' + getPointerAddr('y') + ':' + getPointerAddr('z');
        if (ptrKey !== lastUiPointers || forceUiRefresh) {
            lastUiPointers = ptrKey;
            document.getElementById('valPC').textContent = '0x' + cpu.pc.toString(16).padStart(4, '0').toUpperCase();
            document.getElementById('valSP').textContent = '0x' + cpu.sp.toString(16).padStart(4, '0').toUpperCase();
            document.getElementById('valX').textContent = '0x' + getPointerAddr('x').toString(16).padStart(4, '0').toUpperCase();
            document.getElementById('valY').textContent = '0x' + getPointerAddr('y').toString(16).padStart(4, '0').toUpperCase();
            document.getElementById('valZ').textContent = '0x' + getPointerAddr('z').toString(16).padStart(4, '0').toUpperCase();
        }

        const sregByte = readRAM(IO.SREG);
        if (sregByte !== lastUiSregByte || forceUiRefresh) {
            lastUiSregByte = sregByte;
            const fGrid = document.getElementById('flagsGrid');
            if (fGrid) {
                fGrid.innerHTML = ['I','T','H','S','V','N','Z','C'].map(f =>
                    '<div class="flag-cell ' + (cpu.sreg[f] ? 'flag-on' : '') + '"><span>' + f + '</span><b>' + cpu.sreg[f] + '</b></div>'
                ).join('');
            }
        }

        for (let i = 0; i < 32; i++) {
            const val = cpu.r[i];
            if (val !== lastUiR[i] || forceUiRefresh) {
                lastUiR[i] = val;
                if (regHexEls[i] && regDecEls[i] && regCellEls[i]) {
                    regHexEls[i].textContent = '0x' + val.toString(16).padStart(2, '0').toUpperCase();
                    regDecEls[i].textContent = '(' + val + ')';
                    const isChanged = (cpu.cycles > 0 && !forceUiRefresh);
                    regCellEls[i].classList.toggle('changed', isChanged);
                    regChangedMarks[i] = isChanged ? 1 : 0;
                }
            } else if (regChangedMarks[i]) {
                regCellEls[i].classList.remove('changed');
                regChangedMarks[i] = 0;
            }
        }
        renderMemoryDumps();
    }

    if (activePanels.board) renderHardware();
    if (activePanels.tools) renderToolsTab();
    forceUiRefresh = false;
    updateGutterPcArrow();
}

function setMemView(view) {
    cpu.memView = view;
    document.getElementById('btnMemRAM')?.classList.toggle('active', view === 'ram');
    document.getElementById('btnMemStack')?.classList.toggle('active', view === 'stack');
    document.getElementById('btnMemFlash')?.classList.toggle('active', view === 'flash');
    document.getElementById('btnMemEEPROM')?.classList.toggle('active', view === 'eeprom');
    memDirty = true;
    renderMemoryDumps();
}

function setMemFormat(format) {
    cpu.memFormat = format;
    document.getElementById('btnFmtHex')?.classList.toggle('active', format === 'hex');
    document.getElementById('btnFmtDec')?.classList.toggle('active', format === 'dec');
    memDirty = true;
    renderMemoryDumps();
}

function renderMemoryDumps() {
    const memBox = document.getElementById('memDumpView');
    if (!memBox || !activePanels.cpu) return;
    if (!memDirty && !forceUiRefresh && cpu.memView !== 'stack') return;
    memDirty = false;

    let output = '';
    if (cpu.memView === 'ram') {
        for (let addr = 0x0100; addr <= 0x01F8; addr += 8) {
            let bytes = [];
            for (let b = 0; b < 8; b++) {
                let val = readRAM(addr + b);
                bytes.push(cpu.memFormat === 'dec' ? val.toString(10).padStart(3, '0') : val.toString(16).padStart(2, '0').toUpperCase());
            }
            output += '0x' + addr.toString(16).toUpperCase() + ':  ' + bytes.join('  ') + '\n';
        }
    } else if (cpu.memView === 'stack') {
        for (let addr = 0x08C0; addr <= 0x08F8; addr += 8) {
            let bytes = [];
            for (let b = 0; b < 8; b++) {
                const isSP = ((addr + b) === cpu.sp);
                let val = readRAM(addr + b);
                let valStr = cpu.memFormat === 'dec' ? val.toString(10).padStart(3, '0') : val.toString(16).padStart(2, '0').toUpperCase();
                bytes.push(isSP ? ('[' + valStr + ']') : (' ' + valStr + ' '));
            }
            output += '0x' + addr.toString(16).toUpperCase() + ': ' + bytes.join(' ') + '\n';
        }
    } else if (cpu.memView === 'flash') {
        for (let addr = 0x0000; addr <= 0x00A0; addr += 8) {
            let bytes = [];
            for (let b = 0; b < 8; b++) {
                let val = cpu.flashBytes[addr + b] || 0;
                bytes.push(cpu.memFormat === 'dec' ? val.toString(10).padStart(3, '0') : val.toString(16).padStart(2, '0').toUpperCase());
            }
            output += '0x' + addr.toString(16).padStart(4, '0').toUpperCase() + ':  ' + bytes.join('  ') + '\n';
        }
    } else if (cpu.memView === 'eeprom') {
        for (let addr = 0x0000; addr <= 0x0078; addr += 8) {
            let bytes = [];
            for (let b = 0; b < 8; b++) {
                let val = cpu.eeprom[addr + b] || 0;
                bytes.push(cpu.memFormat === 'dec' ? val.toString(10).padStart(3, '0') : val.toString(16).padStart(2, '0').toUpperCase());
            }
            output += '0x' + addr.toString(16).padStart(4, '0').toUpperCase() + ':  ' + bytes.join('  ') + '\n';
        }
    }
    memBox.textContent = output;
}

/* --- Инспектор Си -> ASM и Smart Watch --- */
function rebuildAsmInspector() {
    const box = document.getElementById('asmInspectorCode');
    if (!box) return;
    if (currentLang !== 'c') {
        box.innerHTML = '<div style="color:var(--text-muted); padding:10px;">Инспектор доступен в режиме Си (C).<br>Переключите язык редактора на C.</div>';
        inspectorNeedsRebuild = false;
        return;
    }
    let out = '';
    for (let i = 0; i < cpu.program.length; i++) {
        const inst = cpu.program[i];
        if (!inst || inst.op === '_word2') continue;
        const lineText = inst.raw || (inst.op + ' ' + (inst.args ? inst.args.join(', ') : ''));
        out += `<div class="inspector-row" id="inspRow_${i}"><span class="inspector-pc-arrow" id="inspArrow_${i}"></span><span class="inspector-addr">${i.toString(16).padStart(4, '0').toUpperCase()}:</span><span class="inspector-code-text">${highlightCode(lineText)}</span></div>`;
    }
    box.innerHTML = out || '<div style="color:var(--text-muted); padding:10px;">Код пуст...</div>';
    inspectorNeedsRebuild = false;
    lastInspectorPc = -1;
}

function updateAsmInspectorCursor() {
    if (currentLang !== 'c' || !activePanels.tools) return;
    if (inspectorNeedsRebuild) rebuildAsmInspector();
    if (lastInspectorPc === cpu.pc) return;

    if (lastInspectorPc !== -1) {
        document.getElementById(`inspRow_${lastInspectorPc}`)?.classList.remove('is-current-pc');
        const prevArrow = document.getElementById(`inspArrow_${lastInspectorPc}`);
        if (prevArrow) prevArrow.textContent = '';
    }
    const curRow = document.getElementById(`inspRow_${cpu.pc}`);
    const curArrow = document.getElementById(`inspArrow_${cpu.pc}`);
    if (curRow) {
        curRow.classList.add('is-current-pc');
        curRow.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
    if (curArrow) curArrow.textContent = '▶';
    lastInspectorPc = cpu.pc;
}

function renderToolsTab() {
    if (inspectorNeedsRebuild) rebuildAsmInspector();
    updateAsmInspectorCursor();
    renderWatchTable();
}

function renderWatchTable() {
    const tbody = document.getElementById('watchTableBody');
    const countBadge = document.getElementById('watchVarsCount');
    if (!tbody || !activePanels.tools) return;

    let wHash = currentLang + ':' + (cpu.symbols ? cpu.symbols.length : 0);
    if (cpu.symbols && cpu.symbols.length > 0) {
        for (let s of cpu.symbols) {
            if (s.locType === 'reg') {
                if (s.location.includes(':')) {
                    const [lo, hi] = s.location.split(':');
                    wHash += '|' + cpu.r[parseReg(lo)] + ',' + cpu.r[parseReg(hi)];
                } else wHash += '|' + cpu.r[parseReg(s.location)];
            } else if (s.locType === 'sram') {
                wHash += '|' + readRAM(parseInt(s.location, 16) || 0x0100);
            }
        }
    } else {
        for (let i = 16; i <= 24; i++) wHash += '|' + cpu.r[i];
    }
    if (wHash === lastWatchHash && !forceUiRefresh) return;
    lastWatchHash = wHash;

    let html = '';
    if (cpu.symbols && cpu.symbols.length > 0) {
        if (countBadge) countBadge.textContent = 'Переменных: ' + cpu.symbols.length;
        cpu.symbols.forEach(sym => {
            let val = 0, is16 = false;
            if (sym.locType === 'reg') {
                if (sym.location.includes(':')) {
                    const [loReg, hiReg] = sym.location.split(':');
                    val = cpu.r[parseReg(loReg)] | (cpu.r[parseReg(hiReg)] << 8);
                    is16 = true;
                } else val = cpu.r[parseReg(sym.location)];
            } else if (sym.locType === 'sram') val = readRAM(parseInt(sym.location, 16) || 0x0100);

            const sVal = is16 ? ((val & 0x8000) ? (val - 65536) : val) : ((val & 0x80) ? (val - 256) : val);
            html += `<tr><td><b>${sym.name}</b></td><td><span class="watch-type-badge">${sym.type}</span></td><td>${sVal} (DEC)</td><td>0x${val.toString(16).padStart(is16 ? 4 : 2, '0').toUpperCase()}</td><td>0b${val.toString(2).padStart(is16 ? 16 : 8, '0')}</td><td><span class="watch-loc-badge">${sym.location}</span></td></tr>`;
        });
    } else {
        if (countBadge) countBadge.textContent = 'Регистры: R16..R24';
        for (let i = 16; i <= 24; i++) {
            const val = cpu.r[i];
            const sVal = (val & 0x80) ? (val - 256) : val;
            html += `<tr><td><b>R${i}</b></td><td><span class="watch-type-badge">reg</span></td><td>${sVal} (DEC)</td><td>0x${val.toString(16).padStart(2, '0').toUpperCase()}</td><td>0b${val.toString(2).padStart(8, '0')}</td><td><span class="watch-loc-badge">CPU</span></td></tr>`;
        }
    }
    tbody.innerHTML = html;
}

function onConverterInput(source) {
    const decInp = document.getElementById('convDec');
    const hexInp = document.getElementById('convHex');
    const binInp = document.getElementById('convBin');
    if (!decInp || !hexInp || !binInp) return;

    let val = 0;
    if (source === 'dec') val = parseInt(decInp.value, 10) || 0;
    if (source === 'hex') val = parseInt(hexInp.value, 16) || 0;
    if (source === 'bin') val = parseInt(binInp.value, 2) || 0;

    val &= 0xFFFF;
    if (source !== 'dec') decInp.value = val;
    if (source !== 'hex') hexInp.value = '0x' + val.toString(16).toUpperCase();
    if (source !== 'bin') binInp.value = '0b' + val.toString(2);
}

/* --- Загрузка и сохранение файлов --- */
function saveCodeToFile() {
    const code = document.getElementById('asmCode').value;
    const ext = currentLang === 'c' ? '.c' : '.asm';
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'program' + ext;
    a.click();
}

function decodeSmartText(buffer) {
    const bytes = new Uint8Array(buffer);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
        try { return new TextDecoder('windows-1251').decode(bytes); }
        catch (e2) { return new TextDecoder('utf-8').decode(bytes); }
    }
}

function loadCodeFromFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        let text = decodeSmartText(e.target.result);
        if (text.charCodeAt(0) === 0xFEFF) text = text.substring(1);
        text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const isC = /\.(c|h)$/i.test(file.name);
        switchLanguageTab(isC ? 'c' : 'asm');
        const ta = document.getElementById('asmCode');
        ta.value = text;
        if (isC) cachedUserCCode = text;
        updateSyntax();
        cpuReset();
        event.target.value = '';
    };
    reader.readAsArrayBuffer(file);
}

function handleFileAction(selectEl) {
    if (!selectEl) return;
    const action = selectEl.value;
    selectEl.selectedIndex = 0;
    if (action === 'open') document.getElementById('fileInput')?.click();
    else if (action === 'save') saveCodeToFile();
    else if (action === 'hex') exportIntelHex();
}

/* --- Шаблоны кода --- */
const PROGRAMS = {
    tpl_asm: {
        hint: "Базовый шаблон <b>AVR Assembler</b>: мигание встроенным светодиодом <b>L (PB5)</b>.",
        lang: "asm",
        code: `; Шаблон программы на AVR Assembler (ATmega328P)
.include "m328pdef.inc"

.org 0x0000
    rjmp start

start:
    ldi r16, 0x20       ; PB5 (светодиод L) на выход
    out DDRB, r16

loop:
    sbi PORTB, 5        ; Включить светодиод L
    cbi PORTB, 5        ; Выключить светодиод L
    rjmp loop`
    },
    tpl_c: {
        hint: "Базовый шаблон <b>C (avr-gcc)</b>: переключение встроенного светодиода <b>L (PB5)</b>.",
        lang: "c",
        code: `// Шаблон программы на Си (avr-gcc, ATmega328P)
#define F_CPU 16000000UL
#include <avr/io.h>

int main(void)
{
    DDRB |= (1 << PB5);      // PB5 (светодиод L) на выход

    while (1)
    {
        PORTB ^= (1 << PB5); // Переключить светодиод L
    }
}`
    }
};

function loadSelectedExample() {
    const key = document.getElementById('exampleSelector').value;
    const banner = document.getElementById('hintBanner');
    const p = PROGRAMS[key];
    if (!p) return;

    cachedUserCCode = '';
    const txtArea = document.getElementById('asmCode');
    currentLang = p.lang || 'asm';
    document.getElementById('btnLangAsm')?.classList.toggle('active', currentLang === 'asm');
    document.getElementById('btnLangC')?.classList.toggle('active', currentLang === 'c');
    document.getElementById('editorTitle').textContent = (currentLang === 'c') ? '⚡ Редактор (C)' : '📝 Редактор (.asm)';
    txtArea.readOnly = false;
    txtArea.value = p.code;
    if (currentLang === 'c') cachedUserCCode = p.code;

    if (banner) {
        if (!p.hint) banner.style.display = 'none';
        else {
            banner.style.display = 'flex';
            document.getElementById('hintText').innerHTML = p.hint;
        }
    }
    updateSyntax();
    cpuReset();
}

/* --- Запуск приложения --- */
document.addEventListener('DOMContentLoaded', () => {
    const txtArea = document.getElementById('asmCode');
    const highlighting = document.getElementById('highlighting');
    const ghostOverlay = document.getElementById('ghostOverlay');
    const gutter = document.getElementById('lineGutter');

    function syncEditorScroll() {
        highlighting.scrollTop = txtArea.scrollTop;
        highlighting.scrollLeft = txtArea.scrollLeft;
        if (ghostOverlay) {
            ghostOverlay.scrollTop = txtArea.scrollTop;
            ghostOverlay.scrollLeft = txtArea.scrollLeft;
        }
        gutter.scrollTop = txtArea.scrollTop;
    }

    let inputDebounce = null;
    function scheduleCompileAfterEdit() {
        updateSyntax();
        updateGhostAutocomplete();
        requestAnimationFrame(syncEditorScroll);
        clearTimeout(inputDebounce);
        inputDebounce = setTimeout(() => cpuReset(), 150);
    }

    txtArea.addEventListener('input', () => {
        clearTimeout(inputDebounce);
        inputDebounce = setTimeout(() => {
            const val = txtArea.value;
            if (val.includes('#include') || val.includes('int main') || val.includes('ISR(')) {
                if (currentLang !== 'c') {
                    currentLang = 'c';
                    document.getElementById('btnLangAsm')?.classList.remove('active');
                    document.getElementById('btnLangC')?.classList.add('active');
                    document.getElementById('editorTitle').textContent = '⚡ Редактор (C)';
                }
            } else if (val.includes('.include') || val.includes('.org') || val.includes('.cseg')) {
                if (currentLang !== 'asm') {
                    currentLang = 'asm';
                    document.getElementById('btnLangAsm')?.classList.add('active');
                    document.getElementById('btnLangC')?.classList.remove('active');
                    document.getElementById('editorTitle').textContent = '📝 Редактор (.asm)';
                }
            }
            updateSyntax();
            updateGhostAutocomplete();
            cpuReset();
        }, 120);
    });

    txtArea.addEventListener('scroll', syncEditorScroll);

    txtArea.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
            e.preventDefault();
            if (currentGhostSuggestion) {
                applyGhostCompletion();
            } else {
                const start = txtArea.selectionStart;
                const end = txtArea.selectionEnd;
                txtArea.value = txtArea.value.substring(0, start) + '    ' + txtArea.value.substring(end);
                txtArea.selectionStart = txtArea.selectionEnd = start + 4;
                scheduleCompileAfterEdit();
            }
            return;
        }

        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            const start = txtArea.selectionStart;
            const end = txtArea.selectionEnd;
            const val = txtArea.value;

            const lineStart = val.lastIndexOf('\n', start - 1) + 1;
            const lineBefore = val.substring(lineStart, start);
            const baseIndent = (lineBefore.match(/^([ \t]*)/) || ['', ''])[1];
            const indentUnit = baseIndent.includes('\t') ? '\t' : '    ';
            const trimmedBefore = lineBefore.trimEnd();
            const opensBrace = trimmedBefore.endsWith('{');
            const charAfter = val[end] || '';

            let insertText = '\n' + baseIndent + (opensBrace ? indentUnit : '');
            let nextCursorPos = start + 1 + baseIndent.length + (opensBrace ? indentUnit.length : 0);
            if (opensBrace && charAfter === '}') insertText += '\n' + baseIndent;

            txtArea.value = val.substring(0, start) + insertText + val.substring(end);
            txtArea.selectionStart = txtArea.selectionEnd = nextCursorPos;
            scheduleCompileAfterEdit();
            return;
        }

        if (e.key === '}' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const start = txtArea.selectionStart;
            const end = txtArea.selectionEnd;
            if (start === end) {
                const val = txtArea.value;
                const lineStart = val.lastIndexOf('\n', start - 1) + 1;
                const lineBefore = val.substring(lineStart, start);
                if (/^[ \t]+$/.test(lineBefore)) {
                    e.preventDefault();
                    let dedented = lineBefore;
                    if (dedented.endsWith('\t')) dedented = dedented.slice(0, -1);
                    else if (dedented.endsWith('    ')) dedented = dedented.slice(0, -4);
                    else dedented = '';

                    txtArea.value = val.substring(0, lineStart) + dedented + '}' + val.substring(end);
                    txtArea.selectionStart = txtArea.selectionEnd = lineStart + dedented.length + 1;
                    scheduleCompileAfterEdit();
                }
            }
        }
    });

    txtArea.addEventListener('keyup', (e) => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) updateGhostAutocomplete();
    });

    txtArea.addEventListener('click', () => updateGhostAutocomplete());
    txtArea.addEventListener('blur', () => {
        currentGhostSuggestion = '';
        if (ghostOverlay) ghostOverlay.innerHTML = '';
    });

    window.addEventListener('resize', () => {
        syncPanelResizers();
        resizeAnalyzerCanvas();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const modal = document.getElementById('ioModal');
            if (modal && modal.style.display !== 'none') closeIoModal();
        }
        if (e.key === 'F5') { e.preventDefault(); toggleRun(); }
        if (e.key === 'F11') {
            e.preventDefault();
            if (e.shiftKey) cpuStepBack();
            else cpuStep();
        }
        if (e.key === 'F9') {
            e.preventDefault();
            toggleBreakpoint(txtArea.value.substring(0, txtArea.selectionStart).split('\n').length);
        }
    });

    if (localStorage.getItem('avr_theme') === 'light') {
        document.body.classList.add('theme-light');
        const txt = document.getElementById('btnThemeText');
        if (txt) txt.textContent = 'Темная';
    }

    initRegistersDom();
    initDragAndDrop();

    if (window.innerWidth <= 900) togglePanel('editor');
    else {
        PANEL_LIST.forEach(name => {
            document.getElementById('panel_' + name)?.classList.toggle('panel-hidden', !activePanels[name]);
            document.getElementById('tabBtn_' + name)?.classList.toggle('active', activePanels[name]);
        });
    }

    syncPanelResizers();
    applyAppZoom();
    renderChannelSelector();
    loadSelectedExample();
    syncAnalogHardware();
    setTimeout(resizeAnalyzerCanvas, 100);
});
