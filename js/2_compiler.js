
/* ==========================================================================
   2_compiler.js - Компилятор Си в ASM, ассемблер опкодов и экспорт Intel HEX
   ========================================================================== */

const AVR_CONSTS = {
    ISC00: 0, ISC01: 1, ISC10: 2, ISC11: 3,
    INT0: 0, INT1: 1, PCIE0: 0, PCIE1: 1, PCIE2: 2,
    TXEN0: 3, RXEN0: 4, UDRIE0: 5, TXCIE0: 6, RXCIE0: 7,
    UCSZ00: 1, UCSZ01: 2, UCSZ02: 2, U2X0: 1, DOR0: 3, FE0: 4, UDRE0: 5, TXC0: 6, RXC0: 7,
    PD0: 0, PD1: 1, PD2: 2, PD3: 3, PD4: 4, PD5: 5, PD6: 6, PD7: 7,
    PORTD0: 0, PORTD1: 1, PORTD2: 2, PORTD3: 3, PORTD4: 4, PORTD5: 5, PORTD6: 6, PORTD7: 7,
    DDD0: 0, DDD1: 1, DDD2: 2, DDD3: 3, DDD4: 4, DDD5: 5, DDD6: 6, DDD7: 7,
    PIND0: 0, PIND1: 1, PIND2: 2, PIND3: 3, PIND4: 4, PIND5: 5, PIND6: 6, PIND7: 7,
    PB0: 0, PB1: 1, PB2: 2, PB3: 3, PB4: 4, PB5: 5, PB6: 6, PB7: 7,
    PORTB0: 0, PORTB1: 1, PORTB2: 2, PORTB3: 3, PORTB4: 4, PORTB5: 5, PORTB6: 6, PORTB7: 7,
    DDB0: 0, DDB1: 1, DDB2: 2, DDB3: 3, DDB4: 4, DDB5: 5, DDB6: 6, DDB7: 7,
    PINB0: 0, PINB1: 1, PINB2: 2, PINB3: 3, PINB4: 4, PINB5: 5, PINB6: 6, PINB7: 7,
    PC0: 0, PC1: 1, PC2: 2, PC3: 3, PC4: 4, PC5: 5, PC6: 6, PC7: 7,
    PORTC0: 0, PORTC1: 1, PORTC2: 2, PORTC3: 3, PORTC4: 4, PORTC5: 5, PORTC6: 6, PORTC7: 7,
    DDC0: 0, DDC1: 1, DDC2: 2, DDC3: 3, DDC4: 4, DDC5: 5, DDC6: 6, DDC7: 7,
    PINC0: 0, PINC1: 1, PINC2: 2, PINC3: 3, PINC4: 4, PINC5: 5, PINC6: 6, PINC7: 7,
    ACD: 7, ACBG: 6, ACO: 5, ACI: 4, ACIE: 3, ACIC: 2, ACIS1: 1, ACIS0: 0,
    ADEN: 7, ADSC: 6, ADATE: 5, ADIF: 4, ADIE: 3, ADPS2: 2, ADPS1: 1, ADPS0: 0,
    REFS1: 7, REFS0: 6, ADLAR: 5
};

const AVR_CONSTS_KEYS = Object.keys(AVR_CONSTS).sort((a,b) => b.length - a.length);
const AVR_CONSTS_REGEX = new RegExp('\\b(' + AVR_CONSTS_KEYS.join('|') + ')\\b', 'g');
const RW_PORTS = ['PORTB','PORTC','PORTD','DDRB','DDRC','DDRD','UCSR0A','UCSR0B','UCSR0C','EICRA','EIMSK','PCICR','PCMSK0','PCMSK1','PCMSK2','ACSR','ADCSRA','ADCSRB','ADMUX'];
const READ_REGS = ['PINB','PINC','PIND','UDR0','UCSR0A','ADCL','ADCH','ACSR','EIFR','PCIFR'];
const RW_PORTS_REGEX = new RegExp('\\b(' + RW_PORTS.join('|') + ')\\s*\\|\\=\\s*([^;]+);');
const AND_NOT_REGEX = new RegExp('\\b(' + RW_PORTS.join('|') + ')\\s*&\\=\\s*~([^;]+);');
const XOR_REGEX = new RegExp('\\b(' + RW_PORTS.join('|') + ')\\s*\\^\\=\\s*([^;]+);');

function isExtReg(name) { return IO[name] !== undefined && IO[name] >= 0x60; }

function evaluateCExpression(expr, defines) {
    if (!expr) return null;
    expr = expr.trim();
    if (defines) {
        for (const [k, v] of Object.entries(defines)) {
            expr = expr.replace(new RegExp('\\b' + k + '\\b', 'g'), v);
        }
    }
    expr = expr.replace(AVR_CONSTS_REGEX, m => AVR_CONSTS[m]);
    expr = expr.replace(/'(.)'/g, (m, c) => c.charCodeAt(0));
    expr = expr.replace(/UL|U|L/gi, '');
    try { return Function("'use strict'; return (" + expr + ");")(); }
    catch (e) { return null; }
}

function scaleThreshold(val) {
    if (val === null || val === undefined) return 0;
    if (val >= 10000) return Math.max(5, Math.round(val / 20000));
    return (val < 0) ? (val & 0xFF) : Math.min(255, val);
}

function compileCToAsm(cCode) {
    cpu.symbols = [];
    const asmList = [];
    let regCounter = 18;
    function allocVarReg() {
        if (regCounter <= 25) return 'r' + (regCounter++);
        cpu.error = 'Превышен лимит локальных переменных C (макс. 8 в R18..R25)';
        return 'r25';
    }
    const varMap = {};
    let labelCounter = 1;
    const controlStack = [];
    const defines = {};
    const globalInits = [];
    let insideMain = false, insideIsr = false;
    let sramPtr = 0x0100;
    const origLines = stripAllComments(cCode, 'c').split('\n');
    const srcLines = [];
    for (let i = 0; i < origLines.length; i++) {
        let text = origLines[i];
        const start = i + 1;
        while (((text.match(/"/g) || []).length % 2) === 1 && i + 1 < origLines.length) {
            text += '\\n' + origLines[++i];
        }
        srcLines.push({ text, lineNum: start });
    }
    let mainLineNum = 1;
    for (const sl of srcLines) {
        if (sl.text.includes('main(')) mainLineNum = sl.lineNum;
        const d = sl.text.trim().match(/^#define\s+([a-zA-Z0-9_]+)\s+(.+)$/);
        if (d) defines[d[1]] = d[2].replace(/UL|U|L/gi, '').trim();
    }
    function push(asm, lineNum) { asmList.push({ asm, lineNum }); }
    function applyDefines(str) {
        for (const [k, v] of Object.entries(defines)) str = str.replace(new RegExp('\\b' + k + '\\b', 'g'), v);
        return str;
    }
    function extractPinAndBit(expr) {
        const portMatch = expr.match(/(PIN[BCD])/i);
        if (!portMatch) return null;
        const port = portMatch[1].toUpperCase();
        let bit = 0;
        const shiftMatch = expr.match(/1\s*<<\s*([a-zA-Z0-9_]+)/i);
        if (shiftMatch) {
            bit = evaluateCExpression(applyDefines(shiftMatch[1]), defines);
            if (bit === null || isNaN(bit)) bit = 0;
        } else {
            const hexMatch = expr.match(/&\s*(0x[0-9a-fA-F]+|\d+)/i);
            if (hexMatch) {
                const mask = evaluateCExpression(hexMatch[1], defines) || 1;
                bit = Math.max(0, Math.round(Math.log2(mask)));
            }
        }
        return { port, bit };
    }
    function emitArrRead(arr, idxToken, lineNum) {
        const info = varMap[arr];
        if (!info) return false;
        if (info.type === 'sram_array') {
            if (/^\d+$/.test(idxToken)) {
                push('lds r16, ' + (info.addr + parseInt(idxToken, 10)), lineNum);
            } else if (varMap[idxToken]) {
                push('ldi xl, low(' + info.addr + ')', lineNum);
                push('ldi xh, high(' + info.addr + ')', lineNum);
                push('add xl, ' + varMap[idxToken].reg, lineNum);
                push('clr r1', lineNum);
                push('adc xh, r1', lineNum);
                push('ld r16, X', lineNum);
            } else return false;
            return true;
        }
        if (info.type === 'string_array') {
            if (/^\d+$/.test(idxToken)) {
                push('ldi zl, low((' + info.label + ' << 1) + ' + idxToken + ')', lineNum);
                push('ldi zh, high((' + info.label + ' << 1) + ' + idxToken + ')', lineNum);
            } else if (varMap[idxToken]) {
                push('ldi zl, low(' + info.label + ' << 1)', lineNum);
                push('ldi zh, high(' + info.label + ' << 1)', lineNum);
                push('add zl, ' + varMap[idxToken].reg, lineNum);
                push('clr r16', lineNum);
                push('adc zh, r16', lineNum);
            } else return false;
            push('lpm r16, Z', lineNum);
            return true;
        }
        return false;
    }
    function emitStore(dst, lineNum) { push((isExtReg(dst) ? 'sts ' : 'out ') + dst + ', r16', lineNum); }
    function emitCondBranch(op, lblFalse, lineNum) {
        if (op === '==') push('brne ' + lblFalse, lineNum);
        else if (op === '!=') push('breq ' + lblFalse, lineNum);
        else if (op === '>=') push('brlo ' + lblFalse, lineNum);
        else if (op === '<') push('brsh ' + lblFalse, lineNum);
        else if (op === '>') { push('breq ' + lblFalse, lineNum); push('brlo ' + lblFalse, lineNum); }
        else if (op === '<=') {
            const skip = '__lbl_skip_' + (labelCounter++);
            push('breq ' + skip, lineNum);
            push('brsh ' + lblFalse, lineNum);
            push(skip + ':', lineNum);
        }
    }
    function isrPrologue(lineNum) {
        push('push r16', lineNum); push('push r17', lineNum);
        push('in r16, SREG', lineNum); push('push r16', lineNum);
    }
    function isrEpilogue(lineNum) {
        push('pop r16', lineNum); push('out SREG, r16', lineNum);
        push('pop r17', lineNum); push('pop r16', lineNum); push('reti', lineNum);
    }
    function splitInline(piece) {
        if (/^else\b/.test(piece) && !/^else\s+if\b/.test(piece)) {
            const rest = piece.substring(4).trim();
            if (rest && !rest.startsWith('{')) return ['else', '{', rest, '}'];
            return [piece];
        }
        if (!/^(if|while)\s*\(/.test(piece)) return [piece];
        let depth = 0, end = -1;
        for (let i = piece.indexOf('('); i < piece.length; i++) {
            if (piece[i] === '(') depth++;
            else if (piece[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
        }
        if (end === -1) return [piece];
        const rest = piece.substring(end + 1).trim();
        if (!rest || rest === ';' || rest.startsWith('{')) return [piece];
        return [piece.substring(0, end + 1), '{', rest, '}'];
    }

    push('.include "m328pdef.inc"', mainLineNum);
    push('rjmp __main', mainLineNum);
    const rawLines = [];
    for (const sl of srcLines) {
        const lineNum = sl.lineNum;
        let l = sl.text.trim();
        if (!l || l.startsWith('#')) continue;
        l = l.replace(/\bPCICR0\b/g, 'PCICR');
        l = l.replace(/([a-zA-Z0-9_]+)\[([a-zA-Z0-9_]+)\+\+\]\s*=\s*([^;]+);/g, '$1[$2] = $3; $2++;');
        l = l.replace(/([a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)\[([a-zA-Z0-9_]+)\+\+\];/g, '$1 = $2[$3]; $3++;');
        l = l.replace(/\b(volatile|const)\s+/g, '');
        if (l.match(/while\s*\(\s*(!?)\s*\(\s*PIN[BCD]/i)) { rawLines.push({ text: l, lineNum }); continue; }
        const pieces = l.replace(/\{/g, '\n{\n').replace(/\}/g, '\n}\n').replace(/;/g, ';\n')
            .split('\n').map(p => p.trim()).filter(Boolean);
        for (let p of pieces) {
            for (let sp of splitInline(p)) rawLines.push({ text: sp, lineNum });
        }
    }

    function isBlockHeader(t) {
        if (t === 'else') return true;
        if (/^(if|else\s+if|while)\s*\(/.test(t) && !t.endsWith(';')) return true;
        return false;
    }
    function wrapSingleBodies(arr) {
        function parseOne(idx) {
            if (idx >= arr.length) return { nodes: [], nextIdx: idx };
            const item = arr[idx];
            if (item.text === '{') {
                const nodes = [item];
                let k = idx + 1;
                while (k < arr.length && arr[k].text !== '}') {
                    const res = parseOne(k);
                    nodes.push(...res.nodes);
                    k = res.nextIdx;
                }
                if (k < arr.length && arr[k].text === '}') { nodes.push(arr[k]); k++; }
                return { nodes, nextIdx: k };
            }
            if (isBlockHeader(item.text)) {
                const nodes = [item];
                let k = idx + 1;
                if (k < arr.length && arr[k].text === '{') {
                    const res = parseOne(k);
                    nodes.push(...res.nodes);
                    k = res.nextIdx;
                } else if (k < arr.length) {
                    const res = parseOne(k);
                    nodes.push({ text: '{', lineNum: item.lineNum }, ...res.nodes, { text: '}', lineNum: item.lineNum });
                    k = res.nextIdx;
                }
                return { nodes, nextIdx: k };
            }
            return { nodes: [item], nextIdx: idx + 1 };
        }
        const out = [];
        let p = 0;
        while (p < arr.length) {
            const res = parseOne(p);
            out.push(...res.nodes);
            p = res.nextIdx;
        }
        return out;
    }

    const normalizedLines = wrapSingleBodies(rawLines);
    rawLines.length = 0;
    rawLines.push(...normalizedLines);

    for (let i = 0; i < rawLines.length; i++) {
        let line = rawLines[i].text;
        const lineNum = rawLines[i].lineNum;
        const strArrMatch = line.match(/\bchar\s+([a-zA-Z0-9_]+)\s*\[\s*\]\s*=\s*(".*?")\s*;/);
        if (strArrMatch) {
            const strLbl = '__str_' + strArrMatch[1];
            push('.cseg', lineNum);
            push(strLbl + ': .db ' + strArrMatch[2] + ', 0', lineNum);
            varMap[strArrMatch[1]] = { type: 'string_array', label: strLbl };
            continue;
        }
        const ramDeclMatch = line.match(/\b(unsigned\s+char|uint8_t|int8_t|char)\s+([^;]+);/);
        if (ramDeclMatch && (line.includes('[') || line.includes(','))) {
            for (let vItem of ramDeclMatch[2].split(',')) {
                vItem = vItem.trim();
                const arrDef = vItem.match(/([a-zA-Z0-9_]+)\s*\[\s*(\d+)\s*\]/);
                if (arrDef) {
                    const aSize = parseInt(arrDef[2], 10);
                    varMap[arrDef[1]] = { type: 'sram_array', addr: sramPtr, size: aSize };
                    cpu.symbols.push({ name: arrDef[1], type: 'uint8_t[' + aSize + ']', size: aSize, locType: 'sram', location: '0x' + sramPtr.toString(16).toUpperCase() });
                    sramPtr += aSize;
                } else {
                    const p = vItem.split('=');
                    const vName = p[0].trim();
                    const initVal = p[1] ? p[1].trim() : '0';
                    const reg = allocVarReg();
                    varMap[vName] = { reg, type: 'uint8_t', size: 1 };
                    cpu.symbols.push({ name: vName, type: 'uint8_t', size: 1, locType: 'reg', location: reg.toUpperCase() });
                    let inst;
                    if (READ_REGS.includes(initVal)) inst = { asm: (isExtReg(initVal) ? 'lds ' : 'in ') + reg + ', ' + initVal, lineNum };
                    else {
                        const cv = evaluateCExpression(applyDefines(initVal), defines);
                        inst = { asm: 'ldi ' + reg + ', ' + ((cv !== null ? cv : 0) & 0xFF), lineNum };
                    }
                    if (!insideMain && !insideIsr) globalInits.push(inst); else asmList.push(inst);
                }
            }
            continue;
        }
        const sumMatch = line.match(/\b(uint16_t|int)\s+([a-zA-Z0-9_]+)\s*=\s*([^;]+);/);
        if (sumMatch && sumMatch[3].includes('+')) {
            const vName = sumMatch[2];
            const terms = sumMatch[3].split('+').map(t => t.trim());
            const regLow = allocVarReg();
            const regHigh = allocVarReg();
            varMap[vName] = { regLow, regHigh, type: 'uint16_t', size: 2 };
            cpu.symbols.push({ name: vName, type: 'uint16_t', size: 2, locType: 'reg', location: regLow.toUpperCase() + ':' + regHigh.toUpperCase() });
            push('clr ' + regLow, lineNum); push('clr ' + regHigh, lineNum); push('clr r1', lineNum);
            for (let term of terms) {
                const elemMatch = term.match(/([a-zA-Z0-9_]+)\[(\d+)\]/);
                if (elemMatch && varMap[elemMatch[1]]?.type === 'sram_array') {
                    push('lds r16, ' + (varMap[elemMatch[1]].addr + parseInt(elemMatch[2], 10)), lineNum);
                    push('add ' + regLow + ', r16', lineNum);
                    push('adc ' + regHigh + ', r1', lineNum);
                }
            }
            continue;
        }
        const arrWriteMatch = line.match(/\b([a-zA-Z0-9_]+)\[([a-zA-Z0-9_]+)\]\s*=\s*([^;]+);/);
        if (arrWriteMatch && varMap[arrWriteMatch[1]]?.type === 'sram_array') {
            const idxToken = arrWriteMatch[2];
            const expr = arrWriteMatch[3].trim();
            const baseAddr = varMap[arrWriteMatch[1]].addr;
            if (expr.includes('>> 8')) {
                const varSrc = expr.replace('>> 8', '').trim();
                if (varMap[varSrc]?.regHigh) push('mov r16, ' + varMap[varSrc].regHigh, lineNum);
            } else if (expr.includes('& 0xFF') || expr.includes('& 255')) {
                const varSrc = expr.replace(/&.+/, '').trim();
                if (varMap[varSrc]?.regLow) push('mov r16, ' + varMap[varSrc].regLow, lineNum);
            } else if (varMap[expr]) {
                push('mov r16, ' + varMap[expr].reg, lineNum);
            } else {
                const cVal = evaluateCExpression(applyDefines(expr), defines);
                push('ldi r16, ' + ((cVal !== null ? cVal : 0) & 0xFF), lineNum);
            }
            if (/^\d+$/.test(idxToken)) {
                push('sts ' + (baseAddr + parseInt(idxToken, 10)) + ', r16', lineNum);
            } else if (varMap[idxToken]) {
                push('ldi xl, low(' + baseAddr + ')', lineNum);
                push('ldi xh, high(' + baseAddr + ')', lineNum);
                push('add xl, ' + varMap[idxToken].reg, lineNum);
                push('clr r1', lineNum);
                push('adc xh, r1', lineNum);
                push('st X, r16', lineNum);
            }
            continue;
        }
        const isrMatch = line.match(/ISR\s*\(\s*([a-zA-Z0-9_]+)\s*\)/);
        if (isrMatch) {
            const vName = isrMatch[1];
            let lbl = '__vector_default';
            if (vName.includes('INT0')) lbl = '__vector_int0';
            else if (vName.includes('INT1')) lbl = '__vector_int1';
            else if (vName.includes('PCINT0')) lbl = '__vector_pcint0';
            else if (vName.includes('PCINT1')) lbl = '__vector_pcint1';
            else if (vName.includes('PCINT2')) lbl = '__vector_pcint2';
            else if (vName.includes('USART_RX')) lbl = '__vector_usart_rx';
            else if (vName.includes('USART_UDRE')) lbl = '__vector_usart_udre';
            else if (vName.includes('USART_TX')) lbl = '__vector_usart_tx';
            else if (vName.includes('ADC')) lbl = '__vector_adc';
            else if (vName.includes('ANALOG_COMP')) lbl = '__vector_analog_comp';
            push(lbl + ':', lineNum);
            isrPrologue(lineNum);
            insideIsr = true;
            controlStack.push({ type: 'isr' });
            continue;
        }
        if (line.includes('main(')) {
            insideMain = true;
            push('__main:', lineNum);
            for (let init of globalInits) asmList.push(init);
            continue;
        }
        if (line.includes('sei()') || line === 'sei;') { push('sei', lineNum); continue; }
        if (line.includes('cli()') || line === 'cli;') { push('cli', lineNum); continue; }
        if (line.includes('_delay_ms')) { push('nop', lineNum); continue; }
        if (line.startsWith('while') && line.includes('PIN')) {
            const isNegated = line.includes('!(') || line.includes('== 0') || line.includes('!(PIN');
            const pinInfo = extractPinAndBit(line);
            if (pinInfo) {
                const waitLbl = '__wait_pin_' + (labelCounter++);
                push(waitLbl + ':', lineNum);
                push('in r16, ' + pinInfo.port, lineNum);
                push((isNegated ? 'sbrs' : 'sbrc') + ' r16, ' + pinInfo.bit, lineNum);
                push('rjmp ' + waitLbl, lineNum);
                continue;
            }
        }
        if (line === '}' || line.startsWith('}')) {
            if (controlStack.length > 0) {
                const top = controlStack[controlStack.length - 1];
                if (top.type === 'if') {
                    if (rawLines[i+1]?.text?.startsWith('else')) {
                        push('rjmp ' + top.lblEnd, lineNum);
                        push(top.lblFalse + ':', lineNum);
                        top.type = 'else';
                    } else {
                        controlStack.pop();
                        push(top.lblFalse + ':', lineNum);
                        push(top.lblEnd + ':', lineNum);
                    }
                } else if (top.type === 'else') {
                    controlStack.pop();
                    push(top.lblEnd + ':', lineNum);
                } else if (top.type === 'while') {
                    controlStack.pop();
                    push('rjmp ' + top.startLbl, lineNum);
                } else if (top.type === 'isr') {
                    controlStack.pop();
                    insideIsr = false;
                    isrEpilogue(lineNum);
                }
            }
            continue;
        }
        if (line.startsWith('else if')) line = line.substring(5).trim();
        if (line.startsWith('else')) { line = line.substring(4).trim(); if (!line || line === '{') continue; }
        if (line === '{') continue;
        const declMatch = line.match(/\b(unsigned\s+char|uint8_t|int8_t|uint16_t|int16_t|uint32_t|int|char)\s+([^;]+);/);
        if (declMatch) {
            const typeName = declMatch[1];
            for (let vItem of declMatch[2].split(',')) {
                const parts = vItem.trim().split('=');
                const vName = parts[0].trim();
                const initVal = parts[1] ? parts[1].trim() : '0';
                const reg = allocVarReg();
                const size = (typeName.includes('32') ? 4 : (typeName.includes('16') || typeName === 'int') ? 2 : 1);
                varMap[vName] = { reg, type: typeName, size };
                cpu.symbols.push({ name: vName, type: typeName, size, locType: 'reg', location: reg.toUpperCase() });
                let inst;
                if (READ_REGS.includes(initVal)) inst = { asm: (isExtReg(initVal) ? 'lds ' : 'in ') + reg + ', ' + initVal, lineNum };
                else {
                    const cv = evaluateCExpression(applyDefines(initVal), defines);
                    inst = { asm: 'ldi ' + reg + ', ' + ((cv !== null ? cv : 0) & 0xFF), lineNum };
                }
                if (!insideMain && !insideIsr) globalInits.push(inst); else asmList.push(inst);
            }
            continue;
        }
        const arrReadMatch = line.match(/\b([a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)\s*\[\s*([a-zA-Z0-9_]+)\s*\]\s*;/);
        if (arrReadMatch) {
            const dst = arrReadMatch[1];
            if (emitArrRead(arrReadMatch[2], arrReadMatch[3], lineNum)) {
                if (varMap[dst]) push('mov ' + varMap[dst].reg + ', r16', lineNum);
                else emitStore(dst, lineNum);
                continue;
            }
        }
        const arrCmpMatch = line.match(/if\s*\(\s*([a-zA-Z0-9_]+)\s*\[\s*([a-zA-Z0-9_]+)\s*\]\s*(==|!=)\s*([^)]+)\)/);
        if (arrCmpMatch) {
            const cmpVal = evaluateCExpression(applyDefines(arrCmpMatch[4].trim()), defines);
            const lblFalse = '__lbl_false_' + (labelCounter++);
            const lblEnd = '__lbl_end_' + (labelCounter++);
            if (emitArrRead(arrCmpMatch[1], arrCmpMatch[2], lineNum)) {
                push('cpi r16, ' + ((cmpVal !== null ? cmpVal : 0) & 0xFF), lineNum);
                emitCondBranch(arrCmpMatch[3], lblFalse, lineNum);
                controlStack.push({ type: 'if', lblFalse, lblEnd });
                continue;
            }
        }
        if (line.startsWith('if') && line.includes('&&')) {
            const condContent = line.substring(line.indexOf('(') + 1, line.lastIndexOf(')'));
            const lblFalse = '__lbl_false_' + (labelCounter++);
            const lblEnd = '__lbl_end_' + (labelCounter++);
            for (let sub of condContent.split('&&').map(c => c.trim())) {
                const m = sub.match(/([a-zA-Z0-9_]+)\s*(==|!=|>=|>|<=|<)\s*([^]+)/);
                if (m && varMap[m[1]]) {
                    const cVal = evaluateCExpression(applyDefines(m[3]), defines);
                    push('cpi ' + varMap[m[1]].reg + ', ' + ((cVal !== null ? cVal : 0) & 0xFF), lineNum);
                    emitCondBranch(m[2], lblFalse, lineNum);
                }
            }
            controlStack.push({ type: 'if', lblFalse, lblEnd });
            continue;
        }
        const portOrMatch = line.match(RW_PORTS_REGEX);
        if (portOrMatch) {
            const portName = portOrMatch[1];
            const mask = evaluateCExpression(applyDefines(portOrMatch[2]), defines) & 0xFF;
            push((isExtReg(portName) ? 'lds' : 'in') + ' r16, ' + portName, lineNum);
            push('ori r16, ' + mask, lineNum);
            push((isExtReg(portName) ? 'sts' : 'out') + ' ' + portName + ', r16', lineNum);
            continue;
        }
        const portAndNotMatch = line.match(AND_NOT_REGEX);
        if (portAndNotMatch) {
            const portName = portAndNotMatch[1];
            const rawExpr = line.substring(line.indexOf('~') + 1, line.lastIndexOf(';')).trim();
            const mask = evaluateCExpression(applyDefines(rawExpr), defines) & 0xFF;
            push((isExtReg(portName) ? 'lds' : 'in') + ' r16, ' + portName, lineNum);
            push('andi r16, ' + ((~mask) & 0xFF), lineNum);
            push((isExtReg(portName) ? 'sts' : 'out') + ' ' + portName + ', r16', lineNum);
            continue;
        }
        const portXorMatch = line.match(XOR_REGEX);
        if (portXorMatch) {
            const portName = portXorMatch[1];
            const mask = evaluateCExpression(applyDefines(portXorMatch[2]), defines) & 0xFF;
            push((isExtReg(portName) ? 'lds' : 'in') + ' r16, ' + portName, lineNum);
            push('ldi r17, ' + mask, lineNum);
            push('eor r16, r17', lineNum);
            push((isExtReg(portName) ? 'sts' : 'out') + ' ' + portName + ', r16', lineNum);
            continue;
        }
        const assignMatch = line.match(/\b([a-zA-Z0-9_]+)\s*=\s*([^;]+);/);
        if (assignMatch) {
            const dst = assignMatch[1].trim();
            const src = assignMatch[2].trim();
            if (dst === 'UBRR0') {
                const cVal = evaluateCExpression(applyDefines(src), defines) || 0;
                push('ldi r16, ' + ((cVal >> 8) & 0xFF), lineNum); push('sts UBRR0H, r16', lineNum);
                push('ldi r16, ' + (cVal & 0xFF), lineNum); push('sts UBRR0L, r16', lineNum);
                continue;
            }
            if (dst === 'UBRR0L' || dst === 'UBRR0H') {
                const cVal = evaluateCExpression(applyDefines(src), defines) || 0;
                push('ldi r16, ' + (cVal & 0xFF), lineNum); push('sts ' + dst + ', r16', lineNum);
                continue;
            }
            if (RW_PORTS.includes(dst) || dst === 'UDR0') {
                const arrAccess = src.match(/^([a-zA-Z0-9_]+)\[([a-zA-Z0-9_]+)\]$/);
                if (arrAccess && emitArrRead(arrAccess[1], arrAccess[2], lineNum)) { emitStore(dst, lineNum); continue; }
                if (READ_REGS.includes(src)) {
                    push((isExtReg(src) ? 'lds' : 'in') + ' r16, ' + src, lineNum);
                    emitStore(dst, lineNum); continue;
                }
                if (varMap[src]) { push((isExtReg(dst) ? 'sts ' : 'out ') + dst + ', ' + varMap[src].reg, lineNum); continue; }
                const cVal = evaluateCExpression(applyDefines(src), defines);
                if (cVal !== null) { push('ldi r16, ' + (cVal & 0xFF), lineNum); emitStore(dst, lineNum); }
                continue;
            }
            if (varMap[dst]) {
                const arrAccess = src.match(/^([a-zA-Z0-9_]+)\[([a-zA-Z0-9_]+)\]$/);
                if (arrAccess && emitArrRead(arrAccess[1], arrAccess[2], lineNum)) {
                    push('mov ' + varMap[dst].reg + ', r16', lineNum); continue;
                }
                if (READ_REGS.includes(src)) {
                    push((isExtReg(src) ? 'lds ' : 'in ') + varMap[dst].reg + ', ' + src, lineNum); continue;
                }
                const bin = src.match(/^([a-zA-Z0-9_]+)\s*([\^&|])\s*([a-zA-Z0-9_]+)$/);
                if (bin && varMap[bin[1]] && varMap[bin[3]]) {
                    const opAsm = { '^': 'eor', '&': 'and', '|': 'or' }[bin[2]];
                    push('mov ' + varMap[dst].reg + ', ' + varMap[bin[1]].reg, lineNum);
                    push(opAsm + ' ' + varMap[dst].reg + ', ' + varMap[bin[3]].reg, lineNum);
                    continue;
                }
                if (varMap[src]) { push('mov ' + varMap[dst].reg + ', ' + varMap[src].reg, lineNum); continue; }
                const cVal = evaluateCExpression(applyDefines(src), defines);
                if (cVal !== null) push('ldi ' + varMap[dst].reg + ', ' + (cVal & 0xFF), lineNum);
                continue;
            }
        }
        if (line.startsWith('if') && line.includes('PIN')) {
            const isNegated = line.includes('!(') || line.includes('== 0') || line.includes('!(PIN');
            const pinInfo = extractPinAndBit(line);
            if (pinInfo) {
                const lblFalse = '__lbl_false_' + (labelCounter++);
                const lblEnd = '__lbl_end_' + (labelCounter++);
                push('in r16, ' + pinInfo.port, lineNum);
                push((isNegated ? 'sbrc' : 'sbrs') + ' r16, ' + pinInfo.bit, lineNum);
                push('rjmp ' + lblFalse, lineNum);
                controlStack.push({ type: 'if', lblFalse, lblEnd });
                continue;
            }
        }
        const ifMatch = line.match(/if\s*\(\s*([a-zA-Z0-9_]+)\s*(==|!=|>=|>|<=|<)\s*([^)]+)\)/);
        if (ifMatch) {
            const cmpVal = evaluateCExpression(applyDefines(ifMatch[3]), defines);
            if (cmpVal !== null && varMap[ifMatch[1]]) {
                const lblFalse = '__lbl_false_' + (labelCounter++);
                const lblEnd = '__lbl_end_' + (labelCounter++);
                push('cpi ' + varMap[ifMatch[1]].reg + ', ' + (scaleThreshold(cmpVal) & 0xFF), lineNum);
                emitCondBranch(ifMatch[2], lblFalse, lineNum);
                controlStack.push({ type: 'if', lblFalse, lblEnd });
                continue;
            }
        }
        if (line.startsWith('while') && line.includes('1')) {
            const startLbl = '__while_start_' + (labelCounter++);
            push(startLbl + ':', lineNum);
            controlStack.push({ type: 'while', startLbl });
            continue;
        }
        const incMatch = line.match(/\b([a-zA-Z0-9_]+)\+\+;/);
        if (incMatch && varMap[incMatch[1]]) { push('inc ' + varMap[incMatch[1]].reg, lineNum); continue; }
        const decMatch = line.match(/\b([a-zA-Z0-9_]+)--;/);
        if (decMatch && varMap[decMatch[1]]) { push('dec ' + varMap[decMatch[1]].reg, lineNum); continue; }
    }
    while (controlStack.length > 0) {
        const top = controlStack.pop();
        if (top.type === 'while') push('rjmp ' + top.startLbl, origLines.length);
        else if (top.type === 'if') { push(top.lblFalse + ':', origLines.length); push(top.lblEnd + ':', origLines.length); }
        else if (top.type === 'else') push(top.lblEnd + ':', origLines.length);
        else if (top.type === 'isr') isrEpilogue(origLines.length);
    }
    return asmList;
}

/* --- Парсер Ассемблера --- */
function evaluateAsmExpression(expr) {
    if (!expr) return 0;
    expr = expr.trim();
    for (const [k, v] of Object.entries(cpu.equConstants)) expr = expr.replace(new RegExp('\\b' + k + '\\b', 'gi'), v);
    for (const [k, v] of Object.entries(AVR_CONSTS)) expr = expr.replace(new RegExp('\\b' + k + '\\b', 'gi'), v);
    for (const [lbl, addr] of Object.entries(cpu.labels)) expr = expr.replace(new RegExp('\\b' + lbl + '\\b', 'gi'), addr);
    if (expr.toLowerCase().includes('ramend')) return 0x08FF;
    expr = expr.replace(/'\\n'/g, '10').replace(/'\\r'/g, '13').replace(/'\\0'/g, '0');
    expr = expr.replace(/'(.)'/g, (m, c) => c.charCodeAt(0));
    expr = expr.replace(/high\s*\(([^)]+)\)/gi, (m, inner) => '((' + inner + ') >> 8) & 0xFF');
    expr = expr.replace(/low\s*\(([^)]+)\)/gi, (m, inner) => '(' + inner + ') & 0xFF');
    expr = expr.replace(/\$([0-9a-fA-F]+)/g, '0x$1');
    try { return Function("'use strict'; return (" + expr + ");")(); }
    catch (e) { return parseInt(expr, 10) || 0; }
}

function parseVal(arg) {
    if (!arg) return 0;
    arg = arg.trim();
    const upper = arg.toUpperCase();
    if (IO[upper] !== undefined) return IO[upper] < 0x60 ? IO[upper] - IO_OFFSET : IO[upper];
    return evaluateAsmExpression(arg);
}

function parseReg(arg) {
    if (!arg) return 0;
    arg = arg.trim().toLowerCase();
    if (cpu.defAliases && cpu.defAliases[arg] !== undefined) return cpu.defAliases[arg];
    const aliases = { 'xl': 26, 'xh': 27, 'x': 26, 'yl': 28, 'yh': 29, 'y': 28, 'zl': 30, 'zh': 31, 'z': 30 };
    if (aliases[arg] !== undefined) return aliases[arg];
    const clean = arg.replace(/[^0-9]/g, '');
    return Math.min(31, Math.max(0, parseInt(clean, 10) || 0));
}

function resolveIoRamAddr(token) {
    if (!token) return 0;
    const upper = token.trim().toUpperCase();
    if (IO[upper] !== undefined) return IO[upper];
    const num = parseVal(token);
    return (num >= 0 && num <= 0x3F) ? num + IO_OFFSET : num;
}

function resolveDataRamAddr(token) {
    if (!token) return 0;
    const upper = token.trim().toUpperCase();
    return IO[upper] !== undefined ? IO[upper] : parseVal(token);
}

function resolveLabel(target, lineNum) {
    if (!target) return null;
    const key = target.trim().toLowerCase();
    if (cpu.labels[key] === undefined) {
        cpu.error = 'Строка ' + lineNum + ': метка "' + target + '" не найдена';
        return null;
    }
    return cpu.labels[key];
}

function stripAllComments(text, lang) {
    let out = '', inStr = false, inChar = false, inBlock = false, inLine = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i], next = text[i + 1];
        if (inLine) { if (ch === '\n') { inLine = false; out += '\n'; } continue; }
        if (inBlock) { if (ch === '*' && next === '/') { inBlock = false; i++; continue; } if (ch === '\n') out += '\n'; continue; }
        if (!inStr && !inChar) {
            if (ch === '/' && next === '/') { inLine = true; i++; continue; }
            if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
            if (lang === 'asm' && ch === ';') { inLine = true; continue; }
        }
        if (ch === '"' && !inChar && text[i - 1] !== '\\') inStr = !inStr;
        else if (ch === "'" && !inStr && text[i - 1] !== '\\') inChar = !inChar;
        out += ch;
    }
    return out;
}

function validateSourceCode(text, lang) {
    cpu.syntaxErrors.clear();
    const cleanText = stripAllComments(text, lang);
    const lines = cleanText.split('\n');
    const defRegs = {};

    if (lang === 'asm') {
        for (let i = 0; i < lines.length; i++) {
            const clean = lines[i].trim();
            const dm = clean.match(/^\.def\s+([a-zA-Z0-9_]+)\s*=\s*r([0-9]+)/i);
            if (dm) defRegs[dm[1].toLowerCase()] = parseInt(dm[2], 10);
        }
    }

    const braceStack = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let inString = false, inChar = false;
        for (let j = 0; j < line.length; j++) {
            const char = line[j];
            if (char === '"' && !inChar && line[j - 1] !== '\\') { inString = !inString; continue; }
            if (char === "'" && !inString && line[j - 1] !== '\\') { inChar = !inChar; continue; }
            if (inString || inChar) continue;

            if (char === '{' || char === '(' || char === '[') braceStack.push({ char, line: i + 1 });
            else if (char === '}' || char === ')' || char === ']') {
                if (braceStack.length === 0) {
                    cpu.syntaxErrors.set(i + 1, "Лишняя закрывающая скобка '" + char + "'"); break;
                }
                const top = braceStack.pop();
                if ((char === '}' && top.char !== '{') || (char === ')' && top.char !== '(') || (char === ']' && top.char !== '[')) {
                    cpu.syntaxErrors.set(i + 1, "Несоответствие скобок: ожидалась '" + top.char + "', получена '" + char + "'"); break;
                }
            }
        }
    }
    if (braceStack.length > 0) {
        const unclosed = braceStack.pop();
        cpu.syntaxErrors.set(unclosed.line, "Незакрытая скобка '" + unclosed.char + "'");
    }

    if (lang === 'asm') {
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();
            if (!line || line.startsWith('.')) continue;
            const subCmds = line.split(':').map(c => c.trim()).filter(Boolean);
            for (let sub of subCmds) {
                if (sub.endsWith(':') || !sub) continue;
                const tokens = sub.split(/\s+/);
                const op = tokens[0].toLowerCase();
                if (KNOWN_OPS.has(op)) {
                    const argsStr = sub.substring(tokens[0].length).trim();
                    const args = argsStr ? argsStr.split(',').map(a => a.trim()) : [];
                    if (['ldi', 'subi', 'sbci', 'andi', 'ori', 'cpi', 'sbr', 'cbr'].includes(op) && args.length >= 1) {
                        const a0 = args[0].toLowerCase();
                        const regNum = (defRegs[a0] !== undefined) ? defRegs[a0] : parseReg(args[0]);
                        if (regNum < 16) cpu.syntaxErrors.set(i + 1, op.toUpperCase() + ' не работает с R' + regNum + '. Разрешены R16..R31');
                    }
                }
            }
        }
    }

    const statusElem = document.getElementById('compilerStatus');
    if (cpu.syntaxErrors.size > 0) {
        const firstErrLine = cpu.syntaxErrors.keys().next().value;
        const errMsg = cpu.syntaxErrors.get(firstErrLine);
        cpu.error = 'Строка ' + firstErrLine + ': ' + errMsg;
        if (statusElem) {
            statusElem.textContent = '❌ ' + cpu.error;
            statusElem.parentElement.classList.add('has-error-text');
        }
    } else {
        if (statusElem) {
            statusElem.parentElement.classList.remove('has-error-text');
            if (!cpu.error) statusElem.textContent = 'Готов';
        }
    }
}

function parseProgram(text) {
    cpu.program = []; cpu.labels = {}; cpu.equConstants = {}; cpu.defAliases = {};
    cpu.flashBytes.fill(0); cpu.error = null;
    inspectorNeedsRebuild = true; lastInspectorPc = -1;
    if (!text) return;
    text = text.replace(/\r/g, '');
    validateSourceCode(text, currentLang);
    if (cpu.syntaxErrors.size > 0) return;

    if (currentLang === 'c') {
        const compiled = compileCToAsm(text);
        let instIndex = 0;
        for (let item of compiled) {
            let line = item.asm.trim();
            if (!line || line.startsWith('.cseg')) continue;
            if (line.includes(':') && !line.toLowerCase().includes('.db')) {
                const parts = line.split(':');
                cpu.labels[parts[0].trim().toLowerCase()] = instIndex;
                line = parts.slice(1).join(':').trim();
                if (!line) continue;
            }
            const lblDbMatch = line.match(/^([a-zA-Z0-9_]+):\s*(\.db\b.*)/i);
            if (lblDbMatch) {
                cpu.labels[lblDbMatch[1].toLowerCase()] = instIndex;
                line = lblDbMatch[2];
            }
            if (line.toLowerCase().startsWith('.db')) {
                const dataStr = line.substring(3).trim();
                let bytePtr = instIndex * 2;
                const items = dataStr.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/);
                for (let itm of items) {
                    itm = itm.trim();
                    if (itm.startsWith('"') && itm.endsWith('"')) {
                        const strVal = itm.slice(1, -1);
                        for (let c = 0; c < strVal.length; c++) {
                            if (strVal[c] === '\\' && c + 1 < strVal.length) {
                                if (strVal[c+1] === 'n') { cpu.flashBytes[bytePtr++] = 10; c++; continue; }
                                if (strVal[c+1] === 'r') { cpu.flashBytes[bytePtr++] = 13; c++; continue; }
                            }
                            cpu.flashBytes[bytePtr++] = strVal.charCodeAt(c);
                        }
                    } else if (itm === "'\\n'") cpu.flashBytes[bytePtr++] = 10;
                    else cpu.flashBytes[bytePtr++] = evaluateAsmExpression(itm) & 0xFF;
                }
                const wordsUsed = Math.ceil((bytePtr - (instIndex * 2)) / 2);
                for (let w = 0; w < wordsUsed; w++) {
                    cpu.program[instIndex + w] = { op: 'nop', args: [], lineNum: item.lineNum, raw: '.db', targetPc: -1 };
                }
                instIndex += wordsUsed;
                continue;
            }
            const tokens = line.split(/\s+/);
            const op = tokens[0].toLowerCase();
            const argsStr = line.substring(tokens[0].length).trim();
            const args = argsStr ? argsStr.split(',').map(a => a.trim()) : [];
            const instObj = { op, args, lineNum: item.lineNum, raw: line, targetPc: -1 };
            cpu.program[instIndex] = instObj;
            if (isTwoWordInstruction(instObj)) {
                cpu.program[instIndex + 1] = { op: '_word2', args: [], lineNum: item.lineNum, raw: '', targetPc: -1 };
                instIndex += 2;
            } else instIndex += 1;
        }
    } else {
        cpu.symbols = [];
        const lines = stripAllComments(text, 'asm').split('\n');
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();
            const eqMatch = line.match(/\.equ\s+([a-zA-Z0-9_]+)\s*=\s*(.+)/i);
            if (eqMatch) cpu.equConstants[eqMatch[1].trim()] = evaluateAsmExpression(eqMatch[2].trim());
            const defMatch = line.match(/\.def\s+([a-zA-Z0-9_]+)\s*=\s*r([0-9]+)/i);
            if (defMatch) {
                cpu.defAliases[defMatch[1].toLowerCase()] = parseInt(defMatch[2], 10);
                cpu.symbols.push({ name: defMatch[1], type: 'reg', size: 1, locType: 'reg', location: 'R' + defMatch[2] });
            }
        }
        let wordIndex = 0;
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i].trim();
            if (!line) continue;
            if (line.toLowerCase().startsWith('.org')) {
                const orgTarget = evaluateAsmExpression(line.substring(4).trim());
                while (wordIndex < orgTarget) {
                    cpu.program[wordIndex] = { op: 'nop', args: [], lineNum: i + 1, raw: 'nop', targetPc: -1 };
                    wordIndex++;
                }
                continue;
            }
            const lblDbMatch = line.match(/^([a-zA-Z0-9_]+):\s*(\.db\b.*)/i);
            if (lblDbMatch) {
                cpu.labels[lblDbMatch[1].toLowerCase()] = wordIndex;
                line = lblDbMatch[2];
            }
            if (line.toLowerCase().startsWith('.db')) {
                const dataStr = line.substring(3).trim();
                let bytePtr = wordIndex * 2;
                const items = dataStr.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/);
                for (let itm of items) {
                    itm = itm.trim();
                    if (itm.startsWith('"') && itm.endsWith('"')) {
                        const strVal = itm.slice(1, -1);
                        for (let c = 0; c < strVal.length; c++) cpu.flashBytes[bytePtr++] = strVal.charCodeAt(c);
                    } else if (itm === "'\\n'") cpu.flashBytes[bytePtr++] = 10;
                    else if (itm === "'\\r'") cpu.flashBytes[bytePtr++] = 13;
                    else cpu.flashBytes[bytePtr++] = evaluateAsmExpression(itm) & 0xFF;
                }
                const wordsUsed = Math.ceil((bytePtr - (wordIndex * 2)) / 2);
                for (let w = 0; w < wordsUsed; w++) {
                    cpu.program[wordIndex + w] = { op: 'nop', args: [], lineNum: i + 1, raw: '.db', targetPc: -1 };
                }
                wordIndex += wordsUsed;
                continue;
            }
            if (line.startsWith('.')) continue;
            const segments = line.split(':');
            for (let sIdx = 0; sIdx < segments.length; sIdx++) {
                const part = segments[sIdx].trim();
                if (!part) continue;
                const hadColonAfter = (sIdx < segments.length - 1);
                const tokens = part.split(/\s+/);
                const first = tokens[0].toLowerCase();
                if (!KNOWN_OPS.has(first)) {
                    if (hadColonAfter && tokens.length === 1) {
                        cpu.labels[first] = wordIndex;
                        continue;
                    }
                    cpu.error = 'Строка ' + (i + 1) + ': неизвестная команда "' + tokens[0] + '"';
                    return;
                }
                const op = first;
                const argsStr = part.substring(tokens[0].length).trim();
                const args = argsStr ? argsStr.split(',').map(a => a.trim()) : [];
                const instObj = { op, args, lineNum: i + 1, raw: part, targetPc: -1 };
                cpu.program[wordIndex] = instObj;
                if (isTwoWordInstruction(instObj)) {
                    cpu.program[wordIndex + 1] = { op: '_word2', args: [], lineNum: i + 1, raw: '', targetPc: -1 };
                    wordIndex += 2;
                } else wordIndex += 1;
            }
        }
    }

    for (let j = 0; j < cpu.program.length; j++) {
        const inst = cpu.program[j];
        if (!inst) { cpu.program[j] = { op: 'nop', args: [], lineNum: 1, raw: 'nop', targetPc: -1 }; continue; }
        if (inst.op === '_word2') continue;
        const a = inst.args || [];
        inst.rd = a[0] ? parseReg(a[0]) : 0;
        inst.rr = a[1] ? parseReg(a[1]) : 0;
        if (['ldi', 'subi', 'sbci', 'andi', 'ori', 'cpi', 'sbr', 'cbr', 'adiw', 'sbiw'].includes(inst.op)) inst.imm = a[1] ? (parseVal(a[1]) & 0xFF) : 0;
        if (inst.op === 'in') inst.ioAddr = a[1] ? resolveIoRamAddr(a[1]) : 0;
        else if (['out', 'sbi', 'cbi', 'sbis', 'sbic'].includes(inst.op)) {
            inst.ioAddr = a[0] ? resolveIoRamAddr(a[0]) : 0;
            if (['sbi', 'cbi', 'sbis', 'sbic'].includes(inst.op)) inst.bit = a[1] ? (parseVal(a[1]) & 0x07) : 0;
        }
        if (['sbrs', 'sbrc', 'bst', 'bld'].includes(inst.op)) inst.bit = a[1] ? (parseVal(a[1]) & 0x07) : 0;
        if (['lds', 'sts'].includes(inst.op)) inst.dataAddr = resolveDataRamAddr(inst.op === 'lds' ? a[1] : a[0]);
        if (['jmp', 'rjmp', 'call', 'rcall', 'breq', 'brne', 'brcs', 'brcc', 'brlo', 'brsh', 'brts', 'brtc', 'brmi', 'brpl', 'brge', 'brlt', 'brhs', 'brhc', 'brvs', 'brvc', 'brls', 'brhi'].includes(inst.op)) {
            const targetLbl = a[0] ? a[0].toLowerCase() : '';
            if (cpu.labels[targetLbl] !== undefined) inst.targetPc = cpu.labels[targetLbl];
        }
    }
}

/* --- Генерация Intel HEX --- */
function encodeAvrInstruction(inst, wordAddr = 0) {
    if (!inst) return [0x00, 0x00];
    const op = inst.op.toLowerCase();
    const a = inst.args || [];
    const le16 = (code) => [code & 0xFF, (code >> 8) & 0xFF];

    const sregFlagBits = {
        sec: 0, clc: 0, sez: 1, clz: 1, sen: 2, cln: 2, sev: 3, clv: 3,
        ses: 4, cls: 4, seh: 5, clh: 5, set: 6, clt: 6, sei: 7, cli: 7
    };
    if (op in sregFlagBits) {
        const isClear = op.startsWith('cl');
        return le16((isClear ? 0x9488 : 0x9408) | (sregFlagBits[op] << 4));
    }

    const brSet = { brcs: 0, brlo: 0, breq: 1, brmi: 2, brvs: 3, brlt: 4, brhs: 5, brts: 6 };
    const brClr = { brcc: 0, brsh: 0, brne: 1, brpl: 2, brvc: 3, brge: 4, brhc: 5, brtc: 6 };
    if (op in brSet || op in brClr) {
        const target = inst.targetPc !== -1 ? inst.targetPc : 0;
        const offset = (target - (wordAddr + 1)) & 0x7F;
        const s = (op in brSet) ? brSet[op] : brClr[op];
        const base = (op in brSet) ? 0xF000 : 0xF400;
        return le16(base | (offset << 3) | s);
    }

    try {
        switch (op) {
            case 'nop':   return [0x00, 0x00];
            case 'ret':   return [0x08, 0x95];
            case 'reti':  return [0x18, 0x95];
            case 'sleep': return [0x88, 0x95];
            case 'break': return [0x98, 0x95];
            case 'wdr':   return [0xA8, 0x95];
            case 'lpm': {
                if (a.length >= 2 && a[1].includes('+')) return le16(0x9005 | (inst.rd << 4));
                if (a.length >= 1 && a[0]) return le16(0x9004 | (inst.rd << 4));
                return [0xC8, 0x95];
            }
            case 'ldi':  return le16(0xE000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'ser':  return le16(0xEF0F | (((inst.rd - 16) & 0x0F) << 4));
            case 'subi': return le16(0x5000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'sbci': return le16(0x4000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'cpi':  return le16(0x3000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'ori': case 'sbr': return le16(0x6000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'andi': return le16(0x7000 | ((inst.imm & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (inst.imm & 0x0F));
            case 'cbr': { const k = (~inst.imm) & 0xFF; return le16(0x7000 | ((k & 0xF0) << 4) | (((inst.rd - 16) & 0x0F) << 4) | (k & 0x0F)); }
            case 'cpc':  return le16(0x0400 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'sbc':  return le16(0x0800 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'add':  return le16(0x0C00 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'cpse': return le16(0x1000 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'cp':   return le16(0x1400 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'sub':  return le16(0x1800 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'adc':  return le16(0x1C00 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'and':  return le16(0x2000 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'eor':  return le16(0x2400 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'or':   return le16(0x2800 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'mov':  return le16(0x2C00 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'mul':  return le16(0x9C00 | ((inst.rr & 0x10) << 5) | (inst.rd << 4) | (inst.rr & 0x0F));
            case 'clr':  return le16(0x2400 | ((inst.rd & 0x10) << 5) | (inst.rd << 4) | (inst.rd & 0x0F));
            case 'tst':  return le16(0x2000 | ((inst.rd & 0x10) << 5) | (inst.rd << 4) | (inst.rd & 0x0F));
            case 'lsl':  return le16(0x0C00 | ((inst.rd & 0x10) << 5) | (inst.rd << 4) | (inst.rd & 0x0F));
            case 'rol':  return le16(0x1C00 | ((inst.rd & 0x10) << 5) | (inst.rd << 4) | (inst.rd & 0x0F));
            case 'movw':  return le16(0x0100 | (((inst.rd >> 1) & 0x0F) << 4) | ((inst.rr >> 1) & 0x0F));
            case 'muls':  return le16(0x0200 | (((inst.rd - 16) & 0x0F) << 4) | ((inst.rr - 16) & 0x0F));
            case 'mulsu': return le16(0x0300 | (((inst.rd - 16) & 0x07) << 4) | ((inst.rr - 16) & 0x07));
            case 'adiw': { const d = ((inst.rd - 24) >> 1) & 0x03; const k = inst.imm & 0x3F; return le16(0x9600 | ((k & 0x30) << 2) | (d << 4) | (k & 0x0F)); }
            case 'sbiw': { const d = ((inst.rd - 24) >> 1) & 0x03; const k = inst.imm & 0x3F; return le16(0x9700 | ((k & 0x30) << 2) | (d << 4) | (k & 0x0F)); }
            case 'com':  return le16(0x9400 | (inst.rd << 4));
            case 'neg':  return le16(0x9401 | (inst.rd << 4));
            case 'swap': return le16(0x9402 | (inst.rd << 4));
            case 'inc':  return le16(0x9403 | (inst.rd << 4));
            case 'asr':  return le16(0x9405 | (inst.rd << 4));
            case 'lsr':  return le16(0x9406 | (inst.rd << 4));
            case 'ror':  return le16(0x9407 | (inst.rd << 4));
            case 'dec':  return le16(0x940A | (inst.rd << 4));
            case 'push': return le16(0x920F | (inst.rd << 4));
            case 'pop':  return le16(0x900F | (inst.rd << 4));
            case 'in': { const port = (inst.ioAddr - IO_OFFSET) & 0x3F; return le16(0xB000 | ((port & 0x30) << 5) | (inst.rd << 4) | (port & 0x0F)); }
            case 'out': { const port = (inst.ioAddr - IO_OFFSET) & 0x3F; return le16(0xB800 | ((port & 0x30) << 5) | (inst.rr << 4) | (port & 0x0F)); }
            case 'cbi':  return le16(0x9800 | (((inst.ioAddr - IO_OFFSET) & 0x1F) << 3) | (inst.bit & 0x07));
            case 'sbic': return le16(0x9900 | (((inst.ioAddr - IO_OFFSET) & 0x1F) << 3) | (inst.bit & 0x07));
            case 'sbi':  return le16(0x9A00 | (((inst.ioAddr - IO_OFFSET) & 0x1F) << 3) | (inst.bit & 0x07));
            case 'sbis': return le16(0x9B00 | (((inst.ioAddr - IO_OFFSET) & 0x1F) << 3) | (inst.bit & 0x07));
            case 'bld':  return le16(0xF800 | (inst.rd << 4) | (inst.bit & 0x07));
            case 'bst':  return le16(0xFA00 | (inst.rd << 4) | (inst.bit & 0x07));
            case 'sbrc': return le16(0xFC00 | (inst.rd << 4) | (inst.bit & 0x07));
            case 'sbrs': return le16(0xFE00 | (inst.rd << 4) | (inst.bit & 0x07));
            case 'ld': {
                const ptr = (a[1] || '').toLowerCase();
                let base = 0x8000;
                if (ptr === 'x') base = 0x900C; else if (ptr === 'x+') base = 0x900D; else if (ptr === '-x') base = 0x900E;
                else if (ptr === 'y') base = 0x8008; else if (ptr === 'y+') base = 0x9009; else if (ptr === '-y') base = 0x900A;
                else if (ptr === 'z') base = 0x8000; else if (ptr === 'z+') base = 0x9001; else if (ptr === '-z') base = 0x9002;
                return le16(base | (inst.rd << 4));
            }
            case 'st': {
                const ptr = (a[0] || '').toLowerCase();
                let base = 0x8200;
                if (ptr === 'x') base = 0x920C; else if (ptr === 'x+') base = 0x920D; else if (ptr === '-x') base = 0x920E;
                else if (ptr === 'y') base = 0x8208; else if (ptr === 'y+') base = 0x9209; else if (ptr === '-y') base = 0x920A;
                else if (ptr === 'z') base = 0x8200; else if (ptr === 'z+') base = 0x9201; else if (ptr === '-z') base = 0x9202;
                return le16(base | (inst.rr << 4));
            }
            case 'sts': {
                const code1 = 0x9200 | (inst.rr << 4);
                return [code1 & 0xFF, (code1 >> 8) & 0xFF, inst.dataAddr & 0xFF, (inst.dataAddr >> 8) & 0xFF];
            }
            case 'lds': {
                const code1 = 0x9000 | (inst.rd << 4);
                return [code1 & 0xFF, (code1 >> 8) & 0xFF, inst.dataAddr & 0xFF, (inst.dataAddr >> 8) & 0xFF];
            }
            case 'jmp': {
                const target = inst.targetPc !== -1 ? inst.targetPc : 0;
                return [0x0C, 0x94, target & 0xFF, (target >> 8) & 0xFF];
            }
            case 'call': {
                const target = inst.targetPc !== -1 ? inst.targetPc : 0;
                return [0x0E, 0x94, target & 0xFF, (target >> 8) & 0xFF];
            }
            case 'rjmp': {
                const target = inst.targetPc !== -1 ? inst.targetPc : 0;
                const offset = (target - (wordAddr + 1)) & 0x0FFF;
                return le16(0xC000 | offset);
            }
            case 'rcall': {
                const target = inst.targetPc !== -1 ? inst.targetPc : 0;
                const offset = (target - (wordAddr + 1)) & 0x0FFF;
                return le16(0xD000 | offset);
            }
        }
    } catch(e) {}
    return [0x00, 0x00];
}

function exportIntelHex() {
    parseProgram(document.getElementById('asmCode').value);
    if (cpu.error) {
        alert('Невозможно создать .HEX: обнаружена ошибка в коде:\n' + cpu.error);
        return;
    }
    const hexBuffer = new Uint8Array(32768);
    for (let i = 0; i < cpu.flashBytes.length; i++) hexBuffer[i] = cpu.flashBytes[i];

    for (let i = 0; i < cpu.program.length; i++) {
        const inst = cpu.program[i];
        if (inst && inst.raw !== '.db' && inst.op !== '_word2') {
            const bytes = encodeAvrInstruction(inst, i);
            for (let b = 0; b < bytes.length; b++) hexBuffer[i * 2 + b] = bytes[b];
        }
    }

    const maxAddr = cpu.program.length * 2;
    let hexText = '';
    for (let addr = 0; addr < maxAddr; addr += 16) {
        const len = Math.min(16, maxAddr - addr);
        let sum = len + ((addr >> 8) & 0xFF) + (addr & 0xFF) + 0x00;
        let line = ':' + len.toString(16).padStart(2, '0').toUpperCase();
        line += addr.toString(16).padStart(4, '0').toUpperCase() + '00';
        for (let b = 0; b < len; b++) {
            const val = hexBuffer[addr + b] || 0;
            line += val.toString(16).padStart(2, '0').toUpperCase();
            sum += val;
        }
        const checksum = ((~sum + 1) & 0xFF).toString(16).padStart(2, '0').toUpperCase();
        hexText += line + checksum + '\n';
    }
    hexText += ':00000001FF\n';

    const blob = new Blob([hexText], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'firmware.hex';
    a.click();
}
