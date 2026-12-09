/** When a link or a notification last said where to go: the app then doesn't open on New chat instead (place.tsx). */
let sentAt = 0;
export const sentSomewhere = () => { sentAt = Date.now(); };
export const sentSince = (at: number) => sentAt >= at;
