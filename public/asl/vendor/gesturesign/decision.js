// Adapted from GestureSign, © 2026 Shashank Yadav (MIT). See LICENSE and ../../NOTICE.txt.
export function softmaxOver(logits, shipped, temperature) {
    const out = new Float64Array(logits.length);
    let max = Number.NEGATIVE_INFINITY;
    for(let i = 0; i < logits.length; i++){
        if (shipped[i]) max = Math.max(max, (logits[i] ?? Number.NaN) / temperature);
    }
    if (!Number.isFinite(max)) return out.fill(Number.NaN);
    let sum = 0;
    for(let i = 0; i < logits.length; i++){
        if (!shipped[i]) continue;
        const e = Math.exp((logits[i] ?? Number.NaN) / temperature - max);
        out[i] = e;
        sum += e;
    }
    for(let i = 0; i < out.length; i++)out[i] = (out[i] ?? 0) / sum;
    return out;
}
export function decide(logits, shipped, calibration, quality = {}, k = 3) {
    if (!shipped.some(Boolean)) return {
        kind: 'nothing',
        top: []
    };
    for(let i = 0; i < logits.length; i++){
        if (!Number.isFinite(logits[i] ?? Number.NaN)) return {
            kind: 'nothing',
            top: []
        };
    }
    const probs = softmaxOver(logits, shipped, calibration.temperature);
    const top = Array.from(probs, (probability, index)=>({
            index,
            probability
        })).filter((g)=>shipped[g.index]).sort((a, b)=>b.probability - a.probability).slice(0, k);
    if (quality.partial) return {
        kind: 'not-sure',
        top,
        reason: 'partial'
    };
    const best = top[0]?.probability ?? 0;
    if (best < calibration.notSureBelow) return {
        kind: 'not-sure',
        top,
        reason: 'low-confidence'
    };
    return {
        kind: 'sign',
        top
    };
}
export function practiceScore(logits, shipped, target, calibration) {
    if (!shipped[target]) return 0;
    const p = softmaxOver(logits, shipped, calibration.temperature)[target] ?? 0;
    return Number.isFinite(p) ? p : 0;
}
