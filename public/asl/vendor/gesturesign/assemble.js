// Adapted from GestureSign, © 2026 Shashank Yadav (MIT). See LICENSE and ../../NOTICE.txt.
import { FRAME_LENGTH, LEFT_HAND_START, N_FACE, N_HAND, N_POSE, POSE_LEFT_WRIST, POSE_RIGHT_WRIST, POSE_START, RIGHT_HAND_START } from './landmarks.js';
function write(frame, start, points, count) {
    for(let i = 0; i < count; i++){
        const p = points[i];
        if (!p) continue;
        frame[(start + i) * 3] = p.x;
        frame[(start + i) * 3 + 1] = p.y;
        frame[(start + i) * 3 + 2] = p.z;
    }
}
function dist(a, b) {
    if (!a || !b) return Number.POSITIVE_INFINITY;
    return Math.hypot(a.x - b.x, a.y - b.y);
}
function assignSides(hands, pose) {
    if (hands.every((h)=>h.side)) return hands.map((h)=>h.side ?? 'right');
    if (pose && pose.length >= N_POSE) {
        const left = pose[POSE_LEFT_WRIST];
        const right = pose[POSE_RIGHT_WRIST];
        const toLeft = hands.map((h)=>dist(h.points[0], left));
        const toRight = hands.map((h)=>dist(h.points[0], right));
        if (hands.length === 1) return [
            (toLeft[0] ?? 0) < (toRight[0] ?? 0) ? 'left' : 'right'
        ];
        const straight = (toRight[0] ?? 0) + (toLeft[1] ?? 0);
        const swapped = (toLeft[0] ?? 0) + (toRight[1] ?? 0);
        return straight <= swapped ? [
            'right',
            'left'
        ] : [
            'left',
            'right'
        ];
    }
    return hands.map((h)=>h.side ?? (h.label === 'Left' ? 'right' : 'left'));
}
export function assembleFrame(detection) {
    const frame = new Float32Array(FRAME_LENGTH).fill(Number.NaN);
    if (detection.face && detection.face.length >= N_FACE) write(frame, 0, detection.face, N_FACE);
    if (detection.pose && detection.pose.length >= N_POSE) {
        write(frame, POSE_START, detection.pose, N_POSE);
    }
    const hands = detection.hands.slice(0, 2);
    const sides = assignSides(hands, detection.pose);
    const used = new Set();
    hands.forEach((hand, i)=>{
        const side = sides[i] ?? 'right';
        if (used.has(side)) return;
        used.add(side);
        write(frame, side === 'left' ? LEFT_HAND_START : RIGHT_HAND_START, hand.points, N_HAND);
    });
    return frame;
}
