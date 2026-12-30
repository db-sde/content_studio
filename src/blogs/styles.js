// The look the blog screens share.
export const card = 'bg-white border border-border rounded-xl shadow-soft';
export const th = 'px-4 py-2.5 text-left text-[11px] font-semibold text-muted bg-off border-y border-border';
export const td = 'px-4 py-3 text-xs text-navy border-b border-border';
export const link = 'font-semibold text-orange hover:underline';
export const label = 'block text-xs font-semibold text-navy mb-1.5';
export const input = 'w-full px-3 py-2 rounded-lg border border-border bg-white text-sm text-navy placeholder:text-muted/60 hover:border-border-strong focus:outline-none focus:ring-2 focus:ring-navy/15 focus:border-navy disabled:bg-off disabled:text-muted';
const button = 'inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const primaryButton = `${button} bg-orange text-white enabled:hover:bg-orange-hover`;
export const secondaryButton = `${button} bg-white text-navy border border-border-strong enabled:hover:border-navy`;
export const dangerButton = `${button} bg-danger text-white enabled:hover:bg-danger-hover`;

export const rupees = (n) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
