// Adapted from GestureSign, © 2026 Shashank Yadav (MIT). See LICENSE and ../../NOTICE.txt.
import { emptyFrame, N_POINTS } from './landmarks.js';
const MAX_CLIPS = 100;
const MAX_FRAMES = 1000;
const MIN_FPS = 1;
const MAX_FPS = 240;
class ReplayFormatError extends Error {
    constructor(what){
        super(`replay clips: ${what}`);
    }
}
function isRecord(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isPointList(v) {
    return Array.isArray(v) && v.length <= N_POINTS && v.every((p)=>typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < N_POINTS);
}
function decodeFrame(flat, points) {
    if (!Array.isArray(flat) || flat.length !== 2 * points.length) {
        throw new ReplayFormatError('bad frame');
    }
    const frame = emptyFrame();
    points.forEach((point, i)=>{
        const x = flat[2 * i];
        const y = flat[2 * i + 1];
        if (x === null || y === null) return;
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y)) {
            throw new ReplayFormatError('bad coordinate');
        }
        frame[point * 3] = x;
        frame[point * 3 + 1] = y;
        frame[point * 3 + 2] = 0;
    });
    return frame;
}
function decodeClip(c, points, credit) {
    if (!isRecord(c) || typeof c['id'] !== 'string' || typeof c['title'] !== 'string') {
        throw new ReplayFormatError('bad clip');
    }
    const { fps, frames } = c;
    if (typeof fps !== 'number' || !(fps >= MIN_FPS && fps <= MAX_FPS)) {
        throw new ReplayFormatError('bad frame rate');
    }
    if (!Array.isArray(frames) || frames.length === 0 || frames.length > MAX_FRAMES) {
        throw new ReplayFormatError('bad frame count');
    }
    return {
        id: c['id'],
        title: c['title'],
        sign: typeof c['sign'] === 'string' ? c['sign'] : null,
        note: typeof c['note'] === 'string' ? c['note'] : '',
        credit,
        fps,
        frames: frames.map((flat)=>decodeFrame(flat, points))
    };
}
export function decodeReplay(raw) {
    if (!isRecord(raw) || !isPointList(raw['points']) || !Array.isArray(raw['clips'])) {
        throw new ReplayFormatError('unexpected format');
    }
    const points = raw['points'];
    const source = raw['source'] === 'asl-signs' ? 'asl-signs' : 'synthetic';
    const credit = typeof raw['credit'] === 'string' ? raw['credit'] : null;
    if (source === 'asl-signs' && !credit) throw new ReplayFormatError('dataset clips need a credit');
    if (raw['clips'].length > MAX_CLIPS) throw new ReplayFormatError('too many clips');
    const clips = raw['clips'].map((c)=>decodeClip(c, points, credit));
    return {
        source,
        clips
    };
}
