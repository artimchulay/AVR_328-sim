/* ==========================================================================
   3_peripherals.js - Вся периферия: плата, пины, LCD 1602, UART, АЦП и осциллограф
   ========================================================================== */

const defaultButtons = [
    { id: 'K1', port: 'D', pin: 2, label: 'PD2 (INT0)', pressed: false, type: 'btn_latch' },
    { id: 'K2', port: 'D', pin: 3, label: 'PD3 (INT1)', pressed: false, type: 'btn_latch' },
    { id: 'K3', port: 'D', pin: 4, label: 'PD4', pressed: false, type: 'btn_latch' },
    { id: 'K4', port: 'B', pin: 0, label: 'PB0 (PCINT0)', pressed: false, type: 'btn_latch' },
    { id: 'K5', port: 'B', pin: 1, label: 'PB1 (PCINT1)', pressed: false, type: 'btn_latch' },
    { id: 'K6', port: 'B', pin: 2, label: 'PB2 (PCINT2)', pressed: false, type: 'btn_latch' },
    { id: 'K7', port: 'B', pin: 3, label: 'PB3', pressed: false, type: 'btn_latch' },
    { id: 'K8', port: 'B', pin: 4, label: 'PB4', pressed: false, type: 'btn_latch' }
];

let vButtons = [...defaultButtons];
let customIoComponents = [];
let lastHwState = { ddrb:-1, portb:-1, ddrd:-1, portd:-1, ddrc:-1, portc:-1, tx:false, port:'', customCount:-1 };
window._serialPort = null;

const lcdState = {
    line1: "AVR Studio 1602 ",
    line2: "Ready to work!  "
};

/* --- Кнопки и состояние пинов --- */
function applyHardwarePins() {
    let pinb = 0xFF, pind = 0xFF, pinc = 0xFF;
    vButtons.forEach(btn => {
        if (btn.pressed) {
            if (btn.port === 'B') pinb &= ~(1 << btn.pin);
            if (btn.port === 'D') pind &= ~(1 << btn.pin);
            if (btn.port === 'C') pinc &= ~(1 << btn.pin);
        }
    });

    const ddrb = readRAM(IO.DDRB), portb = readRAM(IO.PORTB);
    const ddrd = readRAM(IO.DDRD), portd = readRAM(IO.PORTD);
    const ddrc = readRAM(IO.DDRC), portc = readRAM(IO.PORTC);

    pinb = (pinb & ~ddrb) | (portb & ddrb);
    pind = (pind & ~ddrd) | (portd & ddrd);
    pinc = (pinc & ~ddrc) | (portc & ddrc);

    cpu.ram[IO.PINB] = pinb;
    cpu.ram[IO.PIND] = pind;
    cpu.ram[IO.PINC] = pinc;
}

function toggleVButton(id) {
    const btn = vButtons.find(b => b.id === id);
    if (!btn) return;

    if (btn.type === 'btn_mom') {
        btn.pressed = true;
        document.getElementById('vbtn_' + id)?.classList.add('latched');
        setTimeout(() => {
            btn.pressed = false;
            document.getElementById('vbtn_' + id)?.classList.remove('latched');
            syncHardwareState();
            checkInterrupts();
            recordAnalyzerSample(true);
            updateUI();
        }, 150);
    } else {
        btn.pressed = !btn.pressed;
        document.getElementById('vbtn_' + id)?.classList.toggle('latched', btn.pressed);
    }
    syncHardwareState();
    checkInterrupts();
    recordAnalyzerSample(true);
    updateUI();
}

function syncHardwareState() {
    applyHardwarePins();
    writeRAM(IO.SPL, cpu.sp & 0xFF);
    writeRAM(IO.SPH, (cpu.sp >> 8) & 0xFF);

    let sregByte = 0;
    const flags = ['C','Z','N','V','S','H','T','I'];
    for (let i = 0; i < 8; i++) {
        if (cpu.sreg[flags[i]]) sregByte |= (1 << i);
    }
    cpu.ram[IO.SREG] = sregByte;
    cpu.ram.set(cpu.r.subarray(0, 32), 0);

    syncAnalogHardware();
    updateLcdHardware();
}

function selectLedPort(portLetter) {
    cpu.selectedPort = portLetter;
    document.querySelectorAll('#cardLedBar .port-btn').forEach(btn => btn.classList.remove('active'));
    document.getElementById('btnPort' + portLetter)?.classList.add('active');
    document.getElementById('ledPortTitle').textContent = 'Линейка светодиодов (Порт ' + portLetter + ')';
    lastHwState.port = '';
    renderHardware();
}

function renderHardware() {
    const ddrb = readRAM(IO.DDRB), portb = readRAM(IO.PORTB);
    const ddrd = readRAM(IO.DDRD), portd = readRAM(IO.PORTD);
    const ddrc = readRAM(IO.DDRC), portc = readRAM(IO.PORTC);
    const txBusy = cpu.uartTxBusyCycles > 0;

    if (!forceUiRefresh &&
        lastHwState.ddrb === ddrb && lastHwState.portb === portb &&
        lastHwState.ddrd === ddrd && lastHwState.portd === portd &&
        lastHwState.ddrc === ddrc && lastHwState.portc === portc &&
        lastHwState.tx === txBusy &&
        lastHwState.port === cpu.selectedPort &&
        lastHwState.customCount === customIoComponents.length) {
        return;
    }

    lastHwState.ddrb = ddrb; lastHwState.portb = portb;
    lastHwState.ddrd = ddrd; lastHwState.portd = portd;
    lastHwState.ddrc = ddrc; lastHwState.portc = portc;
    lastHwState.tx = txBusy; lastHwState.port = cpu.selectedPort;
    lastHwState.customCount = customIoComponents.length;

    const ledPB5 = document.getElementById('ledPB5');
    if (ledPB5) ledPB5.className = 'led-light ' + (((ddrb & portb) & (1 << 5)) ? 'active-led-yellow' : '');

    const ledTX = document.getElementById('ledTX');
    if (ledTX) ledTX.className = 'led-light ' + ((((ddrd & portd) & (1 << 1)) || txBusy) ? 'active-led-green' : '');

    const ledRX = document.getElementById('ledRX');
    if (ledRX) ledRX.className = 'led-light ' + (((ddrd & portd) & (1 << 0)) ? 'active-led-green' : '');

    let currentVal = 0;
    if (cpu.selectedPort === 'D') currentVal = ddrd & portd;
    else if (cpu.selectedPort === 'B') currentVal = ddrb & portb;
    else if (cpu.selectedPort === 'C') currentVal = ddrc & portc;

    for (let i = 7; i >= 0; i--) {
        const led = document.getElementById('ledPin' + i);
        const bitLbl = document.getElementById('lblPin' + i);
        if (led && bitLbl) {
            bitLbl.textContent = cpu.selectedPort + i;
            led.className = 'led-light ' + ((currentVal & (1 << i)) ? 'active-led-green' : '');
        }
    }

    customIoComponents.forEach(c => {
        if (c.type === 'led') {
            const dVal = readRAM(IO['DDR' + c.port]);
            const pVal = readRAM(IO['PORT' + c.port]);
            const ledEl = document.getElementById('led_' + c.id);
            if (ledEl) {
                ledEl.className = 'led-light ' + (((dVal & pVal) & (1 << c.pin)) ? 'active-led-green' : '');
            }
        }
    });

    renderExtraPins();
    renderLcdScreen();
}

function renderExtraPins() {
    const grid = document.getElementById('extraPinsGrid');
    if (!grid) return;
    const portc = readRAM(IO.PORTC);
    const ddrc = readRAM(IO.DDRC);
    let html = '';
    for (let pin = 0; pin < 6; pin++) {
        const isHigh = ((ddrc & (1 << pin)) !== 0) && ((portc & (1 << pin)) !== 0);
        html += '<div class="led-col"><div class="led-light ' + (isHigh ? 'active-led-green' : '') + '"></div><span class="led-bit-name">PC' + pin + '</span></div>';
    }
    grid.innerHTML = html;
}

/* --- Аналоговый потенциометр (ADC / Компаратор) --- */
function updatePotentiometer(rawVal) {
    cpu.potVal = parseInt(rawVal, 10);
    const volts = (cpu.potVal / 1023 * 5.0).toFixed(2);
    const badge = document.getElementById('potVoltageBadge');
    if (badge) badge.textContent = volts + ' V (ADC: ' + cpu.potVal + ')';
    syncAnalogHardware();
    recordAnalyzerSample(true);
    updateUI();
}

function syncAnalogHardware() {
    const admux = readRAM(IO.ADMUX);
    const isLeftAdjust = (admux & (1 << 5)) !== 0;

    if (isLeftAdjust) {
        cpu.ram[IO.ADCH] = (cpu.potVal >> 2) & 0xFF;
        cpu.ram[IO.ADCL] = (cpu.potVal << 6) & 0xC0;
    } else {
        cpu.ram[IO.ADCL] = cpu.potVal & 0xFF;
        cpu.ram[IO.ADCH] = (cpu.potVal >> 8) & 0x03;
    }

    let acsr = readRAM(IO.ACSR);
    const useBandgap = (acsr & (1 << 6)) !== 0;
    const vAin0 = useBandgap ? 1.1 : 2.5;
    const vAin1 = cpu.potVal / 1023 * 5.0;

    const prevAco = (acsr >> 5) & 1;
    let curAco = (vAin0 > vAin1) ? 1 : 0;
    if (curAco) acsr |= (1 << 5); else acsr &= ~(1 << 5);

    const acis = acsr & 0x03;
    let triggerComp = false;
    if (acis === 0 && curAco !== prevAco) triggerComp = true;
    else if (acis === 2 && prevAco === 1 && curAco === 0) triggerComp = true;
    else if (acis === 3 && prevAco === 0 && curAco === 1) triggerComp = true;

    if (triggerComp) acsr |= (1 << 4);
    cpu.ram[IO.ACSR] = acsr;
}

/* --- Конфигуратор I/O --- */
function openIoModal() {
    document.getElementById('ioModal').style.display = 'flex';
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    updateModalPinHint();
    renderModalCustomList();
    setTimeout(() => document.getElementById('modalIoName')?.focus({ preventScroll: true }), 20);
}

function closeIoModal() { document.getElementById('ioModal').style.display = 'none'; }

function updateModalPinHint() {
    const pin = document.getElementById('modalIoPin').value;
    const hintBox = document.getElementById('modalPinHintText');
    const hints = {
        PD0: 'RXD (Вход UART), Pin Change PCINT16',
        PD1: 'TXD (Выход UART), Pin Change PCINT17',
        PD2: 'Внешнее прерывание INT0, Pin Change PCINT18',
        PD3: 'Внешнее прерывание INT1, Pin Change PCINT19',
        PD4: 'Тактовый вход XCK, Pin Change PCINT20',
        PD5: 'Вход таймера T1, Pin Change PCINT21',
        PD6: 'Вход компаратора AIN0 (+), Pin Change PCINT22',
        PD7: 'Вход компаратора AIN1 (-), Pin Change PCINT23',
        PB0: 'Pin Change прерывание PCINT0 (Группа 0)',
        PB1: 'Pin Change прерывание PCINT1',
        PB2: 'Pin Change прерывание PCINT2',
        PB3: 'Вход SPI MOSI, PCINT3',
        PB4: 'Вход SPI MISO, PCINT4',
        PB5: 'Встроенный светодиод L, SCK, PCINT5',
        PC0: 'Аналоговый вход A0 / ADC0, PCINT8',
        PC1: 'Аналоговый вход A1 / ADC1, PCINT9',
        PC2: 'Аналоговый вход A2 / ADC2, PCINT10',
        PC3: 'Аналоговый вход A3 / ADC3, PCINT11',
        PC4: 'Шина I2C SDA, ADC4, PCINT12',
        PC5: 'Шина I2C SCL, ADC5, PCINT13'
    };
    if (hintBox) hintBox.textContent = 'Назначение: ' + (hints[pin] || 'Дискретный ввод-вывод');
}

function addCustomIoComponent() {
    const typeEl = document.getElementById('modalIoType');
    const pinEl = document.getElementById('modalIoPin');
    const nameEl = document.getElementById('modalIoName');
    const activeBefore = document.activeElement;

    const type = typeEl.value;
    const pinFull = pinEl.value;
    const nameInp = nameEl.value.trim();
    const port = pinFull.charAt(1);
    const pin = parseInt(pinFull.charAt(2), 10);
    const id = 'custom_' + Date.now() + '_' + Math.floor(Math.random() * 100);
    const label = nameInp || pinFull;

    const comp = { id, type, port, pin, pinFull, label, pressed: false };
    customIoComponents.push(comp);
    if (type.startsWith('btn')) vButtons.push(comp);

    nameEl.value = '';
    const usedPins = new Set(customIoComponents.map(c => c.pinFull));
    const opts = Array.from(pinEl.options);
    for (let step = 1; step <= opts.length; step++) {
        const idx = (pinEl.selectedIndex + step) % opts.length;
        if (!usedPins.has(opts[idx].value)) {
            pinEl.selectedIndex = idx;
            break;
        }
    }
    updateModalPinHint();
    forceUiRefresh = true;
    renderCustomComponents();
    syncHardwareState();
    updateUI();

    if (activeBefore === nameEl || activeBefore === pinEl || activeBefore === typeEl) {
        activeBefore.focus({ preventScroll: true });
    } else {
        nameEl.focus({ preventScroll: true });
    }
}

function removeCustomIoComponent(id) {
    customIoComponents = customIoComponents.filter(c => c.id !== id);
    vButtons = vButtons.filter(b => b.id !== id);
    forceUiRefresh = true;
    renderCustomComponents();
    syncHardwareState();
    updateUI();
}

function clearAllCustomIo() {
    customIoComponents = [];
    vButtons = [...defaultButtons];
    forceUiRefresh = true;
    renderCustomComponents();
    syncHardwareState();
    updateUI();
}

function resetIoToDefault() { clearAllCustomIo(); closeIoModal(); }

function renderModalCustomList() {
    const list = document.getElementById('modalCustomList');
    if (!list) return;
    if (customIoComponents.length === 0) {
        list.innerHTML = '<div class="modal-added-empty">Пока ничего не добавлено. Нажмите Enter, чтобы добавить.</div>';
        return;
    }
    const typeIcons = { btn_latch: '🔘 Фикс.', btn_mom: '⏺ Такт.', led: '💡 LED' };
    list.innerHTML = customIoComponents.map(c => {
        const icon = typeIcons[c.type] || '⚙️';
        return `<div class="modal-added-item"><div class="modal-added-info"><span>${icon}</span><span class="modal-added-name">${escapeHtml(c.label)}</span><span class="modal-added-pin">${c.pinFull}</span></div><button type="button" class="modal-added-del" onclick="removeCustomIoComponent('${c.id}')" title="Удалить">✕</button></div>`;
    }).join('');
}

function renderCustomComponents() {
    const card = document.getElementById('customIoCard');
    const grid = document.getElementById('customComponentsGrid');
    renderModalCustomList();
    if (!card || !grid) return;

    if (customIoComponents.length === 0) {
        card.style.display = 'none';
        grid.innerHTML = '';
        return;
    }
    card.style.display = 'block';
    let html = '';
    for (let c of customIoComponents) {
        if (c.type.startsWith('btn')) {
            html += '<div class="custom-item-box">';
            html += '<button type="button" class="btn-remove-custom" onclick="removeCustomIoComponent(\'' + c.id + '\')" title="Удалить">✕</button>';
            html += '<button type="button" class="v-btn ' + (c.pressed ? 'latched' : '') + '" id="vbtn_' + c.id + '" onclick="toggleVButton(\'' + c.id + '\')" style="width:100%;">';
            html += escapeHtml(c.label) + ' <span>' + c.pinFull + '</span></button></div>';
        } else {
            html += '<div class="custom-item-box">';
            html += '<button type="button" class="btn-remove-custom" onclick="removeCustomIoComponent(\'' + c.id + '\')" title="Удалить">✕</button>';
            html += '<div class="led-light" id="led_' + c.id + '"></div>';
            html += '<span class="custom-item-label">' + escapeHtml(c.label) + ' (' + c.pinFull + ')</span></div>';
        }
    }
    grid.innerHTML = html;
}

/* --- Дисплей LCD 1602 --- */
function updateLcdHardware() {
    if (cpu.uartLog.length > 0) {
        const clean = cpu.uartLog.replace(/[\r\n]+/g, ' ');
        lcdState.line1 = (clean.substring(0, 16)).padEnd(16, ' ');
        lcdState.line2 = (clean.substring(16, 32)).padEnd(16, ' ');
    }
}

function renderLcdScreen() {
    const l1 = document.getElementById('lcdLine1');
    const l2 = document.getElementById('lcdLine2');
    if (l1 && l2) {
        l1.textContent = lcdState.line1;
        l2.textContent = lcdState.line2;
    }
}

function clearLcd() {
    lcdState.line1 = "                ";
    lcdState.line2 = "                ";
    renderLcdScreen();
}

/* --- UART и WebSerial --- */
function renderUartTerminal() {
    const term = document.getElementById('uartTerminal');
    if (!term) return;
    if (!cpu.uartLog) {
        term.textContent = "UART готов к работе...";
        return;
    }
    if (cpu.uartFormat === 'hex') {
        const hexOut = [];
        for (let i = 0; i < cpu.uartLog.length; i++) {
            hexOut.push((cpu.uartLog.charCodeAt(i) & 0xFF).toString(16).padStart(2, '0').toUpperCase());
        }
        term.textContent = hexOut.join(' ');
    } else {
        term.textContent = cpu.uartLog;
    }
    term.scrollTop = term.scrollHeight;
}

function toggleUartFormat() {
    cpu.uartFormat = (cpu.uartFormat === 'ascii') ? 'hex' : 'ascii';
    const btn = document.getElementById('btnUartHexMode');
    if (btn) {
        btn.textContent = (cpu.uartFormat === 'hex') ? 'HEX' : 'ASCII';
        btn.classList.toggle('active', cpu.uartFormat === 'hex');
    }
    renderUartTerminal();
}

function appendUartTerminal() { renderUartTerminal(); }

function clearUart() {
    cpu.uartLog = "";
    const term = document.getElementById('uartTerminal');
    if (term) term.textContent = "UART очищен.";
    clearLcd();
}

function sendUartInput() {
    const inp = document.getElementById('serialInput');
    if (!inp || !inp.value) return;
    const text = inp.value;
    inp.value = '';
    for (let i = 0; i < text.length; i++) cpu.rxBuffer.push(text.charCodeAt(i));
    cpu.ram[IO.UCSR0A] |= (1 << 7);
    checkInterrupts();
    updateUI();
}

async function connectRealWebSerial() {
    const btn = document.getElementById('btnWebSerial');
    if (!('serial' in navigator)) {
        alert('Web Serial API не поддерживается данным браузером. Используйте Chrome, Edge или Opera.');
        return;
    }
    try {
        const port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
        window._serialPort = port;

        await port.setSignals({ dataTerminalReady: false });
        await new Promise(r => setTimeout(r, 50));
        await port.setSignals({ dataTerminalReady: true });
        await new Promise(r => setTimeout(r, 50));
        await port.setSignals({ dataTerminalReady: false });

        if (btn) {
            btn.classList.add('connected');
            btn.textContent = '🟢 COM Подключен';
        }

        const reader = port.readable.getReader();
        (async () => {
            try {
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    if (value) {
                        for (let byte of value) cpu.rxBuffer.push(byte);
                        cpu.ram[IO.UCSR0A] |= (1 << 7);
                        checkInterrupts();
                        updateUI();
                    }
                }
            } catch (e) {
                console.warn('Web Serial закрыт:', e);
            } finally {
                reader.releaseLock();
            }
        })();
    } catch (err) {
        alert('Ошибка подключения COM-порта: ' + err.message);
        if (btn) {
            btn.classList.remove('connected');
            btn.textContent = '🌐 COM';
        }
    }
}

/* --- Логический анализатор --- */
const ALL_CHANNELS = [
    { id: 'PD0', port: 'D', pin: 0, label: 'PD0 (RX)', color: '#38bdf8' },
    { id: 'PD1', port: 'D', pin: 1, label: 'PD1 (TX)', color: '#06b6d4' },
    { id: 'PD2', port: 'D', pin: 2, label: 'PD2 (INT0)', color: '#3b82f6' },
    { id: 'PD3', port: 'D', pin: 3, label: 'PD3 (INT1)', color: '#6366f1' },
    { id: 'PD4', port: 'D', pin: 4, label: 'PD4 (K3)',  color: '#8b5cf6' },
    { id: 'PD5', port: 'D', pin: 5, label: 'PD5',       color: '#a855f7' },
    { id: 'PD6', port: 'D', pin: 6, label: 'PD6 (AIN0)', color: '#d946ef' },
    { id: 'PD7', port: 'D', pin: 7, label: 'PD7 (AIN1)', color: '#ec4899' },
    { id: 'PB0', port: 'B', pin: 0, label: 'PB0 (K4)',  color: '#f43f5e' },
    { id: 'PB1', port: 'B', pin: 1, label: 'PB1 (K5)',  color: '#fb7185' },
    { id: 'PB2', port: 'B', pin: 2, label: 'PB2 (K6)',  color: '#f97316' },
    { id: 'PB3', port: 'B', pin: 3, label: 'PB3 (K7)',  color: '#fb923c' },
    { id: 'PB4', port: 'B', pin: 4, label: 'PB4 (K8)',  color: '#facc15' },
    { id: 'PB5', port: 'B', pin: 5, label: 'PB5 (LED L)', color: '#eab308' },
    { id: 'PC0', port: 'C', pin: 0, label: 'PC0 (ADC0)', color: '#84cc16' },
    { id: 'PC1', port: 'C', pin: 1, label: 'PC1 (ADC1)', color: '#22c55e' },
    { id: 'PC2', port: 'C', pin: 2, label: 'PC2 (ADC2)', color: '#10b981' },
    { id: 'PC3', port: 'C', pin: 3, label: 'PC3 (ADC3)', color: '#14b8a6' },
    { id: 'PC4', port: 'C', pin: 4, label: 'PC4 (SDA)',  color: '#2dd4bf' },
    { id: 'PC5', port: 'C', pin: 5, label: 'PC5 (SCL)',  color: '#38bdf8' }
];

let selectedChannelIds = new Set(['PD2', 'PD1', 'PD0', 'PB5', 'PB0']);
const analyzer = { zoom: 1.0, maxSamples: 1500, samples: [] };
let analyzerScheduled = false;
let lastPinSampleHash = -1;

function renderChannelSelector() {
    const container = document.getElementById('analyzerChannelSelector');
    if (!container) return;
    container.innerHTML = ALL_CHANNELS.map(ch => {
        const active = selectedChannelIds.has(ch.id);
        const style = active ? ('border-color:' + ch.color + '; color:' + ch.color + ';') : '';
        return '<span class="ch-badge ' + (active ? 'active' : '') + '" style="' + style + '" onclick="toggleChannel(\'' + ch.id + '\')">' + ch.label + '</span>';
    }).join('');
}

function toggleChannel(chId) {
    if (selectedChannelIds.has(chId)) {
        if (selectedChannelIds.size > 1) selectedChannelIds.delete(chId);
    } else selectedChannelIds.add(chId);
    renderChannelSelector();
    resizeAnalyzerCanvas();
}

function selectChannelPreset(type) {
    if (type === 'd') selectedChannelIds = new Set(['PD0','PD1','PD2','PD3','PD4','PD5','PD6','PD7']);
    else if (type === 'b') selectedChannelIds = new Set(['PB0','PB1','PB2','PB3','PB4','PB5']);
    else if (type === 'c') selectedChannelIds = new Set(['PC0','PC1','PC2','PC3','PC4','PC5']);
    else if (type === 'all') selectedChannelIds = new Set(ALL_CHANNELS.map(c => c.id));
    renderChannelSelector();
    resizeAnalyzerCanvas();
}

function clearAnalyzer() {
    analyzer.samples = [];
    lastPinSampleHash = -1;
    recordAnalyzerSample(true);
    scheduleAnalyzerDraw();
}

function zoomAnalyzer(delta) {
    if (delta > 0 && analyzer.zoom < 8) analyzer.zoom *= 1.5;
    if (delta < 0 && analyzer.zoom > 0.4) analyzer.zoom /= 1.5;
    document.getElementById('analyzerZoomVal').textContent = analyzer.zoom.toFixed(1) + 'x';
    scheduleAnalyzerDraw();
}

function recordAnalyzerSample(force = false) {
    if (!activePanels.analyzer) return;
    const pind = readRAM(IO.PIND), ddrd = readRAM(IO.DDRD), portd = readRAM(IO.PORTD);
    const pinb = readRAM(IO.PINB), ddrb = readRAM(IO.DDRB), portb = readRAM(IO.PORTB);
    const pinc = readRAM(IO.PINC), ddrc = readRAM(IO.DDRC), portc = readRAM(IO.PORTC);

    const currentHash = (portd << 16) ^ (portb << 8) ^ portc ^ (pind << 24) ^ (pinb << 4) ^ pinc ^ (ddrd << 12) ^ (ddrb << 2);
    if (!force && cpu.running && currentHash === lastPinSampleHash && (cpu.cycles % 16 !== 0)) return;
    lastPinSampleHash = currentHash;

    function getPinVal(portLetter, pin) {
        if (portLetter === 'D') return (ddrd & (1 << pin)) ? ((portd >> pin) & 1) : ((pind >> pin) & 1);
        if (portLetter === 'B') return (ddrb & (1 << pin)) ? ((portb >> pin) & 1) : ((pinb >> pin) & 1);
        if (portLetter === 'C') return (ddrc & (1 << pin)) ? ((portc >> pin) & 1) : ((pinc >> pin) & 1);
        return 0;
    }

    const sample = { cycle: cpu.cycles, vals: {} };
    for (let i = 0; i < ALL_CHANNELS.length; i++) {
        const ch = ALL_CHANNELS[i];
        if (selectedChannelIds.has(ch.id)) sample.vals[ch.id] = getPinVal(ch.port, ch.pin);
    }
    analyzer.samples.push(sample);
    if (analyzer.samples.length > analyzer.maxSamples) analyzer.samples.shift();
    scheduleAnalyzerDraw();
}

function scheduleAnalyzerDraw() {
    if (analyzerScheduled || !activePanels.analyzer) return;
    analyzerScheduled = true;
    requestAnimationFrame(() => {
        analyzerScheduled = false;
        drawLogicAnalyzer();
    });
}

function resizeAnalyzerCanvas() {
    const canvas = document.getElementById('logicCanvas');
    const wrapper = document.getElementById('canvasWrapper');
    if (!canvas || !wrapper) return;
    const activeChannels = ALL_CHANNELS.filter(c => selectedChannelIds.has(c.id));
    const trackHeight = 32;
    const requiredH = Math.max(wrapper.clientHeight - 4, activeChannels.length * trackHeight + 20);
    const requiredW = Math.max(wrapper.clientWidth - 4, 420);

    canvas.width = requiredW; canvas.height = requiredH;
    canvas.style.width = requiredW + 'px'; canvas.style.height = requiredH + 'px';
    drawLogicAnalyzer();
}

function drawLogicAnalyzer() {
    if (!activePanels.analyzer) return;
    const canvas = document.getElementById('logicCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const isLight = document.body.classList.contains('theme-light');
    ctx.fillStyle = isLight ? '#fffef8' : '#07090e';
    ctx.fillRect(0, 0, w, h);

    const activeList = ALL_CHANNELS.filter(c => selectedChannelIds.has(c.id));
    if (activeList.length === 0) return;

    const trackHeight = 32;
    const stepX = 5 * analyzer.zoom;
    const totalVisible = Math.floor((w - 95) / stepX);
    const startIdx = Math.max(0, analyzer.samples.length - totalVisible);

    activeList.forEach((ch, idx) => {
        const baseY = 20 + idx * trackHeight;
        const highY = baseY;
        const lowY  = baseY + trackHeight - 12;

        ctx.strokeStyle = isLight ? '#e2dac0' : '#18202e';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(90, lowY);
        ctx.lineTo(w, lowY);
        ctx.stroke();

        ctx.fillStyle = ch.color;
        ctx.font = 'bold 11px "JetBrains Mono", monospace';
        ctx.fillText(ch.label, 8, lowY - 3);

        ctx.strokeStyle = ch.color;
        ctx.lineWidth = 2;
        ctx.beginPath();

        if (analyzer.samples.length === 0) {
            ctx.moveTo(95, lowY); ctx.lineTo(w, lowY); ctx.stroke();
            return;
        }

        let prevVal = analyzer.samples[startIdx]?.vals[ch.id] || 0;
        let prevX = 95, prevY = prevVal ? highY : lowY;
        ctx.moveTo(prevX, prevY);

        for (let i = startIdx + 1; i < analyzer.samples.length; i++) {
            const curVal = analyzer.samples[i].vals[ch.id];
            const curX = 95 + (i - startIdx) * stepX;
            const curY = curVal ? highY : lowY;
            if (curVal !== prevVal) {
                ctx.lineTo(curX, prevY);
                ctx.lineTo(curX, curY);
            } else {
                ctx.lineTo(curX, curY);
            }
            prevVal = curVal; prevX = curX; prevY = curY;
        }
        ctx.stroke();
    });
}
