/* ==========================================================================
   1_engine.js - Регистры, память, АЛУ, прерывания и пошаговый цикл процессора
   ========================================================================== */

const IO = {
    PINB:   0x23, DDRB:   0x24, PORTB:  0x25,
    PINC:   0x26, DDRC:   0x27, PORTC:  0x28,
    PIND:   0x29, DDRD:   0x2A, PORTD:  0x2B,
    EECR:   0x3F, EEDR:   0x40, EEARL:  0x41, EEARH: 0x42,
    TCCR0A: 0x44, TCCR0B: 0x45, TCNT0:  0x46, OCR0A:  0x47, OCR0B: 0x48,
    PCIFR:  0x3B, EIFR:   0x3C, EIMSK:  0x3D,
    SPL:    0x5D, SPH:    0x5E, SREG:   0x5F,
    ACSR:   0x50,
    PCICR:  0x68, EICRA:  0x69,
    PCMSK0: 0x6B, PCMSK1: 0x6C, PCMSK2: 0x6D,
    ADCL:   0x78, ADCH:   0x79,
    ADCSRA: 0x7A, ADCSRB: 0x7B, ADMUX:  0x7C,
    DIDR0:  0x7E, DIDR1:  0x7F,
    UCSR0A: 0xC0, UCSR0B: 0xC1, UCSR0C: 0xC2,
    UBRR0L: 0xC4, UBRR0H: 0xC5, UDR0:   0xC6
};

const IO_OFFSET = 0x20;

const VECTORS = {
    RESET:       0x0000,
    INT0:        0x0002,
    INT1:        0x0004,
    PCINT0:      0x0006,
    PCINT1:      0x0008,
    PCINT2:      0x000A,
    USART_RX:    0x0024,
    USART_UDRE:  0x0026,
    USART_TX:    0x0028,
    ADC:         0x002A,
    ANALOG_COMP: 0x002E
};

const CYCLES = {
    nop: 1, ldi: 1, mov: 1, add: 1, adc: 1, sub: 1, subi: 1, sbc: 1, sbci: 1,
    and: 1, andi: 1, or: 1, ori: 1, eor: 1, com: 1, neg: 1, inc: 1, dec: 1,
    tst: 1, clr: 1, ser: 1, in: 1, out: 1, sec: 1, clc: 1, sez: 1, clz: 1,
    sen: 1, cln: 1, sev: 1, clv: 1, ses: 1, cls: 1, seh: 1, clh: 1, set: 1, clt: 1,
    sei: 1, cli: 1, sbi: 2, cbi: 2, sbis: 1, sbic: 1, sbrs: 1, sbrc: 1, bst: 1, bld: 1, lpm: 3,
    mul: 2, muls: 2, lsl: 1, lsr: 1, asr: 1, rol: 1, ror: 1, cp: 1, cpc: 1, cpi: 1, cpse: 1,
    adiw: 2, sbiw: 2, rjmp: 2, jmp: 3, call: 4, ret: 4, reti: 4,
    lds: 2, sts: 2, ld: 1, st: 1, push: 2, pop: 2,
    breq: 1, brne: 1, brcs: 1, brcc: 1, brlo: 1, brsh: 1,
    brmi: 1, brpl: 1, brge: 1, brlt: 1, brhs: 1, brhc: 1, brts: 1, brtc: 1,
    brvs: 1, brvc: 1, swap: 1, movw: 1, sbr: 1, cbr: 1, mulsu: 2, rcall: 3, brls: 1, brhi: 1, sleep: 1, wdr: 1
};

const MAX_CPU_HISTORY = 300;
let cpuHistory = [];
let memDirty = true;

const cpu = {
    r: new Uint8Array(32),
    prevR: new Uint8Array(32),
    ram: new Uint8Array(0x0900),
    flashBytes: new Uint8Array(32768),
    eeprom: (function() {
        try {
            const s = localStorage.getItem('avr_eeprom');
            if (s) return new Uint8Array(JSON.parse(s));
        } catch(e) {}
        return new Uint8Array(1024);
    })(),
    pc: 0,
    sp: 0x08FF,
    sreg: { C:0, Z:0, N:0, V:0, S:0, H:0, T:0, I:0 },
    cycles: 0,
    running: false,
    timer: null,
    speed: 40,
    program: [],
    labels: {},
    equConstants: {},
    defAliases: {},
    symbols: [],
    breakpoints: new Set(),
    syntaxErrors: new Map(),
    rxBuffer: [],
    uartLog: "",
    uartFormat: 'ascii',
    uartTxBusyCycles: 0,
    error: null,
    selectedPort: 'D',
    memView: 'ram',
    memFormat: 'hex',
    potVal: 0,
    prevPinB: 0xFF,
    prevPinC: 0xFF,
    prevPinD: 0xFF
};

/* --- Доступ к памяти и указателям --- */
function writeRAM(addr, val) {
    val &= 0xFF;
    if (addr < 0 || addr >= cpu.ram.length) return;
    memDirty = true;

    if (addr === IO.PINB) { writeRAM(IO.PORTB, readRAM(IO.PORTB) ^ val); return; }
    if (addr === IO.PINC) { writeRAM(IO.PORTC, readRAM(IO.PORTC) ^ val); return; }
    if (addr === IO.PIND) { writeRAM(IO.PORTD, readRAM(IO.PORTD) ^ val); return; }

    if (addr === IO.EIFR || addr === IO.PCIFR) {
        cpu.ram[addr] &= ~val;
        return;
    }

    if (addr === IO.SREG) {
        cpu.ram[IO.SREG] = val;
        cpu.sreg.C = (val >> 0) & 1; cpu.sreg.Z = (val >> 1) & 1;
        cpu.sreg.N = (val >> 2) & 1; cpu.sreg.V = (val >> 3) & 1;
        cpu.sreg.S = (val >> 4) & 1; cpu.sreg.H = (val >> 5) & 1;
        cpu.sreg.T = (val >> 6) & 1; cpu.sreg.I = (val >> 7) & 1;
        return;
    }

    if (addr === IO.ADCSRA) {
        if ((val & (1 << 7)) && (val & (1 << 6))) {
            syncAnalogHardware();
            val &= ~(1 << 6);
            val |= (1 << 4);
        }
        cpu.ram[IO.ADCSRA] = val;
        return;
    }

    if (addr === IO.EECR) {
        cpu.ram[IO.EECR] = val;
        const eear = readRAM(IO.EEARL) | ((readRAM(IO.EEARH) & 0x03) << 8);
        if (val & (1 << 1)) {
            const dataByte = readRAM(IO.EEDR);
            if (eear < cpu.eeprom.length) {
                cpu.eeprom[eear] = dataByte;
                try { localStorage.setItem('avr_eeprom', JSON.stringify(Array.from(cpu.eeprom))); } catch(e){}
            }
            cpu.ram[IO.EECR] &= ~(1 << 1);
        }
        if (val & (1 << 0)) {
            if (eear < cpu.eeprom.length) cpu.ram[IO.EEDR] = cpu.eeprom[eear];
            cpu.ram[IO.EECR] &= ~(1 << 0);
        }
        return;
    }

    cpu.ram[addr] = val;
    if (addr >= 0 && addr < 32) cpu.r[addr] = val;

    if (addr === IO.SPL) cpu.sp = (cpu.sp & 0xFF00) | val;
    else if (addr === IO.SPH) cpu.sp = (cpu.sp & 0x00FF) | (val << 8);

    else if (addr === IO.UDR0) {
        cpu.uartLog += String.fromCharCode(val);
        cpu.ram[IO.UCSR0A] &= ~(1 << 5);
        cpu.ram[IO.UCSR0A] &= ~(1 << 6);
        cpu.uartTxBusyCycles = 4;
        appendUartTerminal();
    }
}

function readRAM(addr) {
    if (addr >= 0 && addr < 32) return cpu.r[addr];
    if (addr === IO.SREG) {
        return (cpu.sreg.I << 7) | (cpu.sreg.T << 6) | (cpu.sreg.H << 5) | (cpu.sreg.S << 4) |
               (cpu.sreg.V << 3) | (cpu.sreg.N << 2) | (cpu.sreg.Z << 1) | cpu.sreg.C;
    }
    if (addr === IO.UDR0) {
        if (cpu.rxBuffer.length > 0) {
            const b = cpu.rxBuffer.shift();
            if (cpu.rxBuffer.length === 0) cpu.ram[IO.UCSR0A] &= ~(1 << 7);
            return b;
        }
        cpu.ram[IO.UCSR0A] &= ~(1 << 7);
        return 0;
    }
    return cpu.ram[addr] || 0;
}

function pushStack(val) { writeRAM(cpu.sp, val & 0xFF); cpu.sp = (cpu.sp - 1) & 0xFFFF; }
function popStack() { cpu.sp = (cpu.sp + 1) & 0xFFFF; return readRAM(cpu.sp); }

function getPointerAddr(name) {
    name = name.toLowerCase();
    if (name.includes('x')) return (cpu.r[27] << 8) | cpu.r[26];
    if (name.includes('y')) return (cpu.r[29] << 8) | cpu.r[28];
    if (name.includes('z')) return (cpu.r[31] << 8) | cpu.r[30];
    return 0;
}

function setPointerAddr(name, val) {
    name = name.toLowerCase(); val &= 0xFFFF;
    if (name.includes('x')) { cpu.r[26] = val & 0xFF; cpu.r[27] = (val >> 8) & 0xFF; }
    else if (name.includes('y')) { cpu.r[28] = val & 0xFF; cpu.r[29] = (val >> 8) & 0xFF; }
    else if (name.includes('z')) { cpu.r[30] = val & 0xFF; cpu.r[31] = (val >> 8) & 0xFF; }
}

function isTwoWordInstruction(inst) {
    if (!inst) return false;
    return ['jmp', 'call', 'lds', 'sts'].includes(inst.op.toLowerCase());
}

/* --- Флаги АЛУ --- */
function setFlagsAdd(a, b, res) {
    const Rd3 = (a >> 3) & 1, Rr3 = (b >> 3) & 1, R3 = (res >> 3) & 1;
    const Rd7 = (a >> 7) & 1, Rr7 = (b >> 7) & 1, R7 = (res >> 7) & 1;
    cpu.sreg.H = ((Rd3 & Rr3) | (Rr3 & !R3) | (!R3 & Rd3)) ? 1 : 0;
    cpu.sreg.C = (res > 0xFF) ? 1 : 0;
    cpu.sreg.Z = ((res & 0xFF) === 0) ? 1 : 0;
    cpu.sreg.N = (res & 0x80) ? 1 : 0;
    cpu.sreg.V = ((Rd7 & Rr7 & !R7) | (!Rd7 & !Rr7 & R7)) ? 1 : 0;
    cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V;
}

function setFlagsSub(a, b, res, isSbc = false) {
    const Rd3 = (a >> 3) & 1, Rr3 = (b >> 3) & 1, R3 = (res >> 3) & 1;
    const Rd7 = (a >> 7) & 1, Rr7 = (b >> 7) & 1, R7 = (res >> 7) & 1;
    cpu.sreg.H = ((!Rd3 & Rr3) | (Rr3 & R3) | (R3 & !Rd3)) ? 1 : 0;
    cpu.sreg.C = ((!Rd7 & Rr7) | (Rr7 & R7) | (R7 & !Rd7)) ? 1 : 0;
    cpu.sreg.Z = (isSbc ? (((res & 0xFF) === 0) && cpu.sreg.Z) : ((res & 0xFF) === 0)) ? 1 : 0;
    cpu.sreg.N = (res & 0x80) ? 1 : 0;
    cpu.sreg.V = ((Rd7 & !Rr7 & !R7) | (!Rd7 & Rr7 & R7)) ? 1 : 0;
    cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V;
}

function setFlagsLogic(val) {
    cpu.sreg.Z = ((val & 0xFF) === 0) ? 1 : 0;
    cpu.sreg.N = (val & 0x80) ? 1 : 0;
    cpu.sreg.V = 0;
    cpu.sreg.S = cpu.sreg.N;
}

/* --- Прерывания --- */
function checkInterrupts() {
    const curPind = readRAM(IO.PIND);
    const curPinb = readRAM(IO.PINB);
    const curPinc = readRAM(IO.PINC);
    const eicra = readRAM(IO.EICRA);
    let eifr = readRAM(IO.EIFR);
    let pcifr = readRAM(IO.PCIFR);

    const isc0 = eicra & 0x03;
    const pd2Now = (curPind >> 2) & 1;
    const pd2Prev = (cpu.prevPinD >> 2) & 1;
    if (isc0 === 0 && pd2Now === 0) eifr |= (1 << 0);
    else if (isc0 === 1 && pd2Now !== pd2Prev) eifr |= (1 << 0);
    else if (isc0 === 2 && pd2Prev === 1 && pd2Now === 0) eifr |= (1 << 0);
    else if (isc0 === 3 && pd2Prev === 0 && pd2Now === 1) eifr |= (1 << 0);

    const isc1 = (eicra >> 2) & 0x03;
    const pd3Now = (curPind >> 3) & 1;
    const pd3Prev = (cpu.prevPinD >> 3) & 1;
    if (isc1 === 0 && pd3Now === 0) eifr |= (1 << 1);
    else if (isc1 === 1 && pd3Now !== pd3Prev) eifr |= (1 << 1);
    else if (isc1 === 2 && pd3Prev === 1 && pd3Now === 0) eifr |= (1 << 1);
    else if (isc1 === 3 && pd3Prev === 0 && pd3Now === 1) eifr |= (1 << 1);

    cpu.ram[IO.EIFR] = eifr;
    const pcmsk0 = readRAM(IO.PCMSK0);
    const pcmsk1 = readRAM(IO.PCMSK1);
    const pcmsk2 = readRAM(IO.PCMSK2);
    if ((curPinb ^ cpu.prevPinB) & pcmsk0) pcifr |= (1 << 0);
    if ((curPinc ^ cpu.prevPinC) & pcmsk1) pcifr |= (1 << 1);
    if ((curPind ^ cpu.prevPinD) & pcmsk2) pcifr |= (1 << 2);
    cpu.ram[IO.PCIFR] = pcifr;

    cpu.prevPinB = curPinb;
    cpu.prevPinC = curPinc;
    cpu.prevPinD = curPind;

    if (cpu.sreg.I === 1) {
        const eimsk = readRAM(IO.EIMSK);
        const pcicr = readRAM(IO.PCICR);
        const ucsrb = readRAM(IO.UCSR0B);
        const ucsra = readRAM(IO.UCSR0A);
        const acsr = readRAM(IO.ACSR);
        const adcsra = readRAM(IO.ADCSRA);

        if ((eimsk & 0x01) && (eifr & 0x01)) {
            if (isc0 !== 0) cpu.ram[IO.EIFR] &= ~0x01;
            dispatchInterrupt(VECTORS.INT0, '__vector_int0');
            return;
        }
        if ((eimsk & 0x02) && (eifr & 0x02)) {
            if (isc1 !== 0) cpu.ram[IO.EIFR] &= ~0x02;
            dispatchInterrupt(VECTORS.INT1, '__vector_int1');
            return;
        }
        if ((pcicr & 0x01) && (pcifr & 0x01)) {
            cpu.ram[IO.PCIFR] &= ~0x01;
            dispatchInterrupt(VECTORS.PCINT0, '__vector_pcint0');
            return;
        }
        if ((pcicr & 0x02) && (pcifr & 0x02)) {
            cpu.ram[IO.PCIFR] &= ~0x02;
            dispatchInterrupt(VECTORS.PCINT1, '__vector_pcint1');
            return;
        }
        if ((pcicr & 0x04) && (pcifr & 0x04)) {
            cpu.ram[IO.PCIFR] &= ~0x04;
            dispatchInterrupt(VECTORS.PCINT2, '__vector_pcint2');
            return;
        }
        if ((acsr & (1 << 3)) && (acsr & (1 << 4))) {
            cpu.ram[IO.ACSR] &= ~(1 << 4);
            dispatchInterrupt(VECTORS.ANALOG_COMP, '__vector_analog_comp');
            return;
        }
        if ((adcsra & (1 << 3)) && (adcsra & (1 << 4))) {
            cpu.ram[IO.ADCSRA] &= ~(1 << 4);
            dispatchInterrupt(VECTORS.ADC, '__vector_adc');
            return;
        }
        if ((ucsrb & (1 << 7)) && (ucsra & (1 << 7))) {
            dispatchInterrupt(VECTORS.USART_RX, '__vector_usart_rx');
            return;
        }
        if ((ucsrb & (1 << 5)) && (ucsra & (1 << 5))) {
            dispatchInterrupt(VECTORS.USART_UDRE, '__vector_usart_udre');
            return;
        }
        if ((ucsrb & (1 << 6)) && (ucsra & (1 << 6))) {
            cpu.ram[IO.UCSR0A] &= ~(1 << 6);
            dispatchInterrupt(VECTORS.USART_TX, '__vector_usart_tx');
            return;
        }
    }
}

function dispatchInterrupt(vectorWordAddr, vectorLabel) {
    pushStack(cpu.pc & 0xFF);
    pushStack((cpu.pc >> 8) & 0xFF);
    cpu.sreg.I = 0;
    if (currentLang === 'c' && cpu.labels[vectorLabel] !== undefined) cpu.pc = cpu.labels[vectorLabel];
    else if (cpu.program[vectorWordAddr]) cpu.pc = vectorWordAddr;
    else if (cpu.labels[vectorLabel] !== undefined) cpu.pc = cpu.labels[vectorLabel];
}

/* --- Исполнение инструкций и шаг назад --- */
function saveCpuSnapshot() {
    cpuHistory.push({
        r: new Uint8Array(cpu.r),
        prevR: new Uint8Array(cpu.prevR),
        ram: new Uint8Array(cpu.ram),
        pc: cpu.pc, sp: cpu.sp,
        sreg: { ...cpu.sreg },
        cycles: cpu.cycles,
        uartLog: cpu.uartLog,
        uartTxBusyCycles: cpu.uartTxBusyCycles,
        rxBuffer: [...cpu.rxBuffer],
        prevPinB: cpu.prevPinB, prevPinC: cpu.prevPinC, prevPinD: cpu.prevPinD,
        potVal: cpu.potVal,
        btnStates: vButtons.map(b => b.pressed),
        analyzerLen: analyzer.samples.length,
        lcd: { line1: lcdState.line1, line2: lcdState.line2 }
    });
    if (cpuHistory.length > MAX_CPU_HISTORY) cpuHistory.shift();
}

function cpuStepBack() {
    if (cpuHistory.length === 0) return;
    haltExecution();
    cpu.error = null;
    forceUiRefresh = true; memDirty = true;
    lastUiSregByte = -1; lastWatchHash = '';

    const snap = cpuHistory.pop();
    cpu.r.set(snap.r); cpu.prevR.set(snap.prevR); cpu.ram.set(snap.ram);
    cpu.pc = snap.pc; cpu.sp = snap.sp;
    cpu.sreg = { ...snap.sreg }; cpu.cycles = snap.cycles;
    cpu.uartLog = snap.uartLog; cpu.uartTxBusyCycles = snap.uartTxBusyCycles;
    cpu.rxBuffer = [...snap.rxBuffer];
    cpu.prevPinB = snap.prevPinB; cpu.prevPinC = snap.prevPinC; cpu.prevPinD = snap.prevPinD;
    cpu.potVal = snap.potVal;
    lcdState.line1 = snap.lcd.line1; lcdState.line2 = snap.lcd.line2;

    vButtons.forEach((btn, idx) => {
        if (idx < snap.btnStates.length) {
            btn.pressed = snap.btnStates[idx];
            document.getElementById('vbtn_' + btn.id)?.classList.toggle('latched', btn.pressed);
        }
    });

    const potRange = document.getElementById('potRange');
    if (potRange) potRange.value = cpu.potVal;
    const potBadge = document.getElementById('potVoltageBadge');
    if (potBadge) potBadge.textContent = (cpu.potVal / 1023 * 5.0).toFixed(2) + ' V (ADC: ' + cpu.potVal + ')';

    renderUartTerminal();
    if (analyzer.samples.length > snap.analyzerLen) analyzer.samples.length = snap.analyzerLen;
    lastPinSampleHash = -1;

    syncHardwareState();
    scheduleAnalyzerDraw();
    updateUI();
}

function cpuStep(silent = false, recordHistory = true) {
    if (cpu.pc < 0) cpu.pc = 0;
    if (cpu.error) { haltExecution(); if (!silent) updateUI(); return; }
    if (cpu.program.length === 0) parseProgram(document.getElementById('asmCode').value);
    if (cpu.program.length === 0 || cpu.error || cpu.pc >= cpu.program.length) {
        haltExecution(); if (!silent) updateUI(); return;
    }

    const inst = cpu.program[cpu.pc];
    if (!inst) { haltExecution(); if (!silent) updateUI(); return; }
    const op = inst.op;
    if (op === 'break') { haltExecution(); if (!silent) updateUI(); return; }

    if (recordHistory) saveCpuSnapshot();
    cpu.prevR.set(cpu.r);
    let nextPC = cpu.pc + (isTwoWordInstruction(inst) ? 2 : 1);

    if (cpu.uartTxBusyCycles > 0) {
        cpu.uartTxBusyCycles--;
        if (cpu.uartTxBusyCycles === 0) {
            cpu.ram[IO.UCSR0A] |= (1 << 5);
            cpu.ram[IO.UCSR0A] |= (1 << 6);
        }
    }

    switch (op) {
        case 'ldi': cpu.r[inst.rd] = inst.imm; break;
        case 'mov': cpu.r[inst.rd] = cpu.r[inst.rr]; break;
        case 'in':  cpu.r[inst.rd] = readRAM(inst.ioAddr); break;
        case 'out': writeRAM(inst.ioAddr, cpu.r[inst.rr]); break;
        case 'lds': cpu.r[inst.rd] = readRAM(inst.dataAddr); break;
        case 'sts': writeRAM(inst.dataAddr, cpu.r[inst.rr]); break;
        case 'ld': {
            let addr = getPointerAddr(inst.args[1].replace('+', '').replace('-', ''));
            if (inst.args[1].includes('-')) { addr--; setPointerAddr(inst.args[1].replace('-', ''), addr); }
            cpu.r[inst.rd] = readRAM(addr);
            if (inst.args[1].includes('+')) setPointerAddr(inst.args[1].replace('+', ''), addr + 1);
            break;
        }
        case 'st': {
            let addr = getPointerAddr(inst.args[0].replace('+', '').replace('-', ''));
            if (inst.args[0].includes('-')) { addr--; setPointerAddr(inst.args[0].replace('-', ''), addr); }
            writeRAM(addr, cpu.r[inst.rr]);
            if (inst.args[0].includes('+')) setPointerAddr(inst.args[0].replace('+', ''), addr + 1);
            break;
        }
        case 'push': pushStack(cpu.r[inst.rd]); break;
        case 'pop':  cpu.r[inst.rd] = popStack(); break;
        case 'clr':  cpu.r[inst.rd] = 0; setFlagsLogic(0); break;
        case 'ser':  cpu.r[inst.rd] = 0xFF; break;
        case 'lpm': {
            const isPostInc = inst.args.length >= 2 && inst.args[1].includes('+');
            const zAddr = getPointerAddr('z');
            cpu.r[inst.rd] = cpu.flashBytes[zAddr] || 0;
            if (isPostInc) setPointerAddr('z', zAddr + 1);
            break;
        }
        case 'mul': {
            const res = (cpu.r[inst.rd] * cpu.r[inst.rr]) & 0xFFFF;
            cpu.r[0] = res & 0xFF; cpu.r[1] = (res >> 8) & 0xFF;
            cpu.sreg.C = ((res >> 15) & 1); cpu.sreg.Z = (res === 0) ? 1 : 0;
            break;
        }
        case 'muls': {
            const a = (cpu.r[inst.rd] << 24) >> 24;
            const b = (cpu.r[inst.rr] << 24) >> 24;
            const res = a * b;
            cpu.r[0] = res & 0xFF; cpu.r[1] = (res >> 8) & 0xFF;
            cpu.sreg.C = ((res >> 15) & 1) ? 1 : 0;
            cpu.sreg.Z = ((res & 0xFFFF) === 0) ? 1 : 0;
            break;
        }
        case 'mulsu': {
            const a = (cpu.r[inst.rd] << 24) >> 24;
            const res = a * cpu.r[inst.rr];
            cpu.r[0] = res & 0xFF; cpu.r[1] = (res >> 8) & 0xFF;
            cpu.sreg.C = ((res >> 15) & 1) ? 1 : 0;
            cpu.sreg.Z = ((res & 0xFFFF) === 0) ? 1 : 0;
            break;
        }
        case 'bst': cpu.sreg.T = (cpu.r[inst.rd] >> inst.bit) & 1; break;
        case 'bld': {
            if (cpu.sreg.T) cpu.r[inst.rd] |= (1 << inst.bit);
            else cpu.r[inst.rd] &= ~(1 << inst.bit);
            break;
        }
        case 'sbi': writeRAM(inst.ioAddr, readRAM(inst.ioAddr) | (1 << inst.bit)); break;
        case 'cbi': writeRAM(inst.ioAddr, readRAM(inst.ioAddr) & ~(1 << inst.bit)); break;
        case 'sbis': if ((readRAM(inst.ioAddr) & (1 << inst.bit)) !== 0) nextPC += isTwoWordInstruction(cpu.program[nextPC]) ? 2 : 1; break;
        case 'sbic': if ((readRAM(inst.ioAddr) & (1 << inst.bit)) === 0) nextPC += isTwoWordInstruction(cpu.program[nextPC]) ? 2 : 1; break;
        case 'sbrs': if ((cpu.r[inst.rd] & (1 << inst.bit)) !== 0) nextPC += isTwoWordInstruction(cpu.program[nextPC]) ? 2 : 1; break;
        case 'sbrc': if ((cpu.r[inst.rd] & (1 << inst.bit)) === 0) nextPC += isTwoWordInstruction(cpu.program[nextPC]) ? 2 : 1; break;
        case 'add': { const res = cpu.r[inst.rd] + cpu.r[inst.rr]; setFlagsAdd(cpu.r[inst.rd], cpu.r[inst.rr], res); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'adc': { const res = cpu.r[inst.rd] + cpu.r[inst.rr] + cpu.sreg.C; setFlagsAdd(cpu.r[inst.rd], cpu.r[inst.rr], res); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'sub': { const res = cpu.r[inst.rd] - cpu.r[inst.rr]; setFlagsSub(cpu.r[inst.rd], cpu.r[inst.rr], res); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'subi': { const res = cpu.r[inst.rd] - inst.imm; setFlagsSub(cpu.r[inst.rd], inst.imm, res); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'sbc': { const res = cpu.r[inst.rd] - cpu.r[inst.rr] - cpu.sreg.C; setFlagsSub(cpu.r[inst.rd], cpu.r[inst.rr], res, true); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'sbci': { const res = cpu.r[inst.rd] - inst.imm - cpu.sreg.C; setFlagsSub(cpu.r[inst.rd], inst.imm, res, true); cpu.r[inst.rd] = res & 0xFF; break; }
        case 'inc': {
            const prev = cpu.r[inst.rd]; const res = (prev + 1) & 0xFF; cpu.r[inst.rd] = res;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = (prev === 0x7F) ? 1 : 0; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'dec': {
            const prev = cpu.r[inst.rd]; const res = (prev - 1) & 0xFF; cpu.r[inst.rd] = res;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = (prev === 0x80) ? 1 : 0; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'neg': {
            const val = cpu.r[inst.rd]; const res = (0 - val) & 0xFF;
            cpu.sreg.H = ((res & 0x0F) > 0) ? 1 : 0; cpu.sreg.C = (res !== 0) ? 1 : 0;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = (val === 0x80) ? 1 : 0; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V;
            cpu.r[inst.rd] = res; break;
        }
        case 'com': { const res = (~cpu.r[inst.rd]) & 0xFF; cpu.r[inst.rd] = res; cpu.sreg.C = 1; setFlagsLogic(res); break; }
        case 'and': { cpu.r[inst.rd] &= cpu.r[inst.rr]; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'andi': { cpu.r[inst.rd] &= inst.imm; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'or': { cpu.r[inst.rd] |= cpu.r[inst.rr]; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'ori': { cpu.r[inst.rd] |= inst.imm; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'sbr': { cpu.r[inst.rd] |= inst.imm; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'cbr': { cpu.r[inst.rd] &= (~inst.imm) & 0xFF; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'eor': { cpu.r[inst.rd] ^= cpu.r[inst.rr]; setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'tst': { setFlagsLogic(cpu.r[inst.rd]); break; }
        case 'lsl': {
            const prev = cpu.r[inst.rd]; const res = (prev << 1) & 0xFF; cpu.r[inst.rd] = res;
            cpu.sreg.C = (prev & 0x80) ? 1 : 0; cpu.sreg.H = (prev & 0x08) ? 1 : 0;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = cpu.sreg.N ^ cpu.sreg.C; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'lsr': {
            const prev = cpu.r[inst.rd]; const res = prev >> 1; cpu.r[inst.rd] = res;
            cpu.sreg.C = (prev & 0x01) ? 1 : 0; cpu.sreg.Z = (res === 0) ? 1 : 0;
            cpu.sreg.N = 0; cpu.sreg.V = cpu.sreg.C; cpu.sreg.S = cpu.sreg.V; break;
        }
        case 'asr': {
            const prev = cpu.r[inst.rd]; const res = (prev >> 1) | (prev & 0x80); cpu.r[inst.rd] = res;
            cpu.sreg.C = (prev & 0x01) ? 1 : 0; cpu.sreg.Z = (res === 0) ? 1 : 0;
            cpu.sreg.N = (res & 0x80) ? 1 : 0; cpu.sreg.V = cpu.sreg.N ^ cpu.sreg.C; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'rol': {
            const prev = cpu.r[inst.rd]; const oldC = cpu.sreg.C; const res = ((prev << 1) | oldC) & 0xFF;
            cpu.r[inst.rd] = res; cpu.sreg.C = (prev & 0x80) ? 1 : 0; cpu.sreg.H = (prev & 0x08) ? 1 : 0;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = cpu.sreg.N ^ cpu.sreg.C; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'ror': {
            const prev = cpu.r[inst.rd]; const oldC = cpu.sreg.C; const res = (prev >> 1) | (oldC << 7);
            cpu.r[inst.rd] = res; cpu.sreg.C = (prev & 0x01) ? 1 : 0;
            cpu.sreg.Z = (res === 0) ? 1 : 0; cpu.sreg.N = (res & 0x80) ? 1 : 0;
            cpu.sreg.V = cpu.sreg.N ^ cpu.sreg.C; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'swap': { const val = cpu.r[inst.rd]; cpu.r[inst.rd] = ((val & 0x0F) << 4) | ((val & 0xF0) >> 4); break; }
        case 'movw': { cpu.r[inst.rd] = cpu.r[inst.rr]; cpu.r[inst.rd + 1] = cpu.r[inst.rr + 1]; break; }
        case 'cpc': { const res = cpu.r[inst.rd] - cpu.r[inst.rr] - cpu.sreg.C; setFlagsSub(cpu.r[inst.rd], cpu.r[inst.rr], res, true); break; }
        case 'adiw': {
            const rLow = inst.rd; const k = inst.imm; const curVal = cpu.r[rLow] | (cpu.r[rLow + 1] << 8);
            const res = curVal + k; cpu.r[rLow] = res & 0xFF; cpu.r[rLow + 1] = (res >> 8) & 0xFF;
            cpu.sreg.Z = ((res & 0xFFFF) === 0) ? 1 : 0; cpu.sreg.N = (res & 0x8000) ? 1 : 0;
            cpu.sreg.V = (!((curVal >> 15) & 1) && ((res >> 15) & 1)) ? 1 : 0;
            cpu.sreg.C = (!((res >> 15) & 1) && ((curVal >> 15) & 1)) ? 1 : 0; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'sbiw': {
            const rLow = inst.rd; const k = inst.imm; const curVal = cpu.r[rLow] | (cpu.r[rLow + 1] << 8);
            const res = curVal - k; cpu.r[rLow] = res & 0xFF; cpu.r[rLow + 1] = (res >> 8) & 0xFF;
            cpu.sreg.Z = ((res & 0xFFFF) === 0) ? 1 : 0; cpu.sreg.N = (res & 0x8000) ? 1 : 0;
            cpu.sreg.V = (((curVal >> 15) & 1) && !((res >> 15) & 1)) ? 1 : 0;
            cpu.sreg.C = (((res >> 15) & 1) && !((curVal >> 15) & 1)) ? 1 : 0; cpu.sreg.S = cpu.sreg.N ^ cpu.sreg.V; break;
        }
        case 'cp':  setFlagsSub(cpu.r[inst.rd], cpu.r[inst.rr], cpu.r[inst.rd] - cpu.r[inst.rr]); break;
        case 'cpi': setFlagsSub(cpu.r[inst.rd], inst.imm, cpu.r[inst.rd] - inst.imm); break;
        case 'cpse': if (cpu.r[inst.rd] === cpu.r[inst.rr]) nextPC += isTwoWordInstruction(cpu.program[nextPC]) ? 2 : 1; break;
        case 'jmp':
        case 'rjmp': nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'call':
        case 'rcall': {
            const target = (inst.targetPc !== -1) ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum);
            if (target !== null) { pushStack(nextPC & 0xFF); pushStack((nextPC >> 8) & 0xFF); nextPC = target; }
            break;
        }
        case 'ret':  { const high = popStack(); const low = popStack(); nextPC = (high << 8) | low; break; }
        case 'reti': { const high = popStack(); const low = popStack(); nextPC = (high << 8) | low; cpu.sreg.I = 1; break; }
        case 'breq': if (cpu.sreg.Z === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brne': if (cpu.sreg.Z === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brcs':
        case 'brlo': if (cpu.sreg.C === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brcc':
        case 'brsh': if (cpu.sreg.C === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brmi': if (cpu.sreg.N === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brpl': if (cpu.sreg.N === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brts': if (cpu.sreg.T === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brtc': if (cpu.sreg.T === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brge': if ((cpu.sreg.N ^ cpu.sreg.V) === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brlt': if ((cpu.sreg.N ^ cpu.sreg.V) === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brvs': if (cpu.sreg.V === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brvc': if (cpu.sreg.V === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brhs': if (cpu.sreg.H === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brhc': if (cpu.sreg.H === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brls': if ((cpu.sreg.C | cpu.sreg.Z) === 1) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'brhi': if ((cpu.sreg.C | cpu.sreg.Z) === 0) nextPC = (inst.targetPc !== -1 ? inst.targetPc : resolveLabel(inst.args[0], inst.lineNum)) ?? nextPC; break;
        case 'sec': cpu.sreg.C = 1; break; case 'clc': cpu.sreg.C = 0; break;
        case 'sez': cpu.sreg.Z = 1; break; case 'clz': cpu.sreg.Z = 0; break;
        case 'sen': cpu.sreg.N = 1; break; case 'cln': cpu.sreg.N = 0; break;
        case 'sev': cpu.sreg.V = 1; break; case 'clv': cpu.sreg.V = 0; break;
        case 'ses': cpu.sreg.S = 1; break; case 'cls': cpu.sreg.S = 0; break;
        case 'seh': cpu.sreg.H = 1; break; case 'clh': cpu.sreg.H = 0; break;
        case 'set': cpu.sreg.T = 1; break; case 'clt': cpu.sreg.T = 0; break;
        case 'sei': cpu.sreg.I = 1; break; case 'cli': cpu.sreg.I = 0; break;
        case 'sleep': case 'wdr': case '_word2': case 'nop': break;
    }

    cpu.pc = nextPC;
    cpu.cycles += CYCLES[op] || 1;

    applyHardwarePins();
    checkInterrupts();

    if (!silent) {
        syncHardwareState();
        recordAnalyzerSample(true);
        updateUI();
    }

    if (cpu.running && cpu.pc < cpu.program.length) {
        if (cpu.breakpoints.has(cpu.program[cpu.pc].lineNum)) {
            haltExecution();
            syncHardwareState();
            updateUI();
        }
    }
}

function haltExecution() {
    cpu.running = false;
    clearTimeout(cpu.timer);
    document.getElementById('btnRun')?.classList.remove('running');
    const rIcon = document.getElementById('runIcon');
    const rText = document.getElementById('runText');
    if (rIcon) rIcon.textContent = '▶';
    if (rText) rText.textContent = 'Пуск';
}

function toggleRun() {
    if (cpu.error) return;
    if (cpu.pc >= cpu.program.length) cpu.pc = 0;
    cpu.running = !cpu.running;
    const btn = document.getElementById('btnRun');
    if (cpu.running) {
        btn?.classList.add('running');
        const rIcon = document.getElementById('runIcon');
        const rText = document.getElementById('runText');
        if (rIcon) rIcon.textContent = '⏸';
        if (rText) rText.textContent = 'Пауза';
        runLoop();
    } else {
        haltExecution();
    }
}

let lastUiRenderTime = 0;
function runLoop() {
    if (!cpu.running) return;
    let delay = 16, batchSize = 1;
    if (cpu.speed <= 50) {
        delay = Math.max(16, Math.floor(1000 / cpu.speed));
    } else {
        delay = 16;
        batchSize = Math.min(500, Math.max(1, Math.round(cpu.speed / 25)));
    }
    saveCpuSnapshot();
    for (let i = 0; i < batchSize; i++) {
        cpuStep(true, false);
        if (!cpu.running || cpu.error) {
            haltExecution();
            break;
        }
    }
    syncHardwareState();
    recordAnalyzerSample(true);
    const now = performance.now();
    if (now - lastUiRenderTime >= 30 || !cpu.running) {
        lastUiRenderTime = now;
        updateUI();
    }
    if (cpu.running) cpu.timer = setTimeout(runLoop, delay);
}

function cpuReset() {
    haltExecution();
    cpuHistory = [];
    forceUiRefresh = true; memDirty = true;
    lastUiSregByte = -1; lastUiPointers = '';
    lastWatchHash = ''; lastHwState.port = '';

    cpu.r.fill(0); cpu.prevR.fill(0); cpu.ram.fill(0);
    cpu.pc = 0; cpu.sp = 0x08FF; cpu.cycles = 0;
    cpu.sreg = { C:0, Z:0, N:0, V:0, S:0, H:0, T:0, I:0 };
    cpu.rxBuffer = []; cpu.uartLog = ""; cpu.uartTxBusyCycles = 0;
    cpu.prevPinB = 0xFF; cpu.prevPinC = 0xFF; cpu.prevPinD = 0xFF;
    cpu.ram[IO.UCSR0A] = (1 << 5);

    vButtons.forEach(btn => {
        btn.pressed = false;
        document.getElementById('vbtn_' + btn.id)?.classList.remove('latched');
    });

    parseProgram(document.getElementById('asmCode').value);
    syncHardwareState();
    clearAnalyzer();
    clearLcd();
    renderUartTerminal();
    updateUI();
}

function updateSpeed(val) {
    const num = Math.min(10000, Math.max(1, parseInt(val, 10) || 40));
    cpu.speed = num;
    const sInp = document.getElementById('speedInput');
    if (sInp) sInp.value = num;
}

function updateSpeedManual(val) {
    if (val === '') return;
    const parsed = parseInt(val, 10);
    if (isNaN(parsed)) return;
    const num = Math.min(10000, Math.max(1, parsed));
    cpu.speed = num;
    const sRange = document.getElementById('speedRange');
    if (sRange) sRange.value = Math.min(400, num);
}

function normalizeSpeedInput(inp) {
    const num = Math.min(10000, Math.max(1, parseInt(inp.value, 10) || 40));
    inp.value = num; cpu.speed = num;
    const sRange = document.getElementById('speedRange');
    if (sRange) sRange.value = Math.min(400, num);
}
