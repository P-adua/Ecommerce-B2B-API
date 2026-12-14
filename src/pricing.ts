export const SHIPPING_TYPES = ["normal", "expresso", "transportadora", "maritimo"] as const;
export type ShippingType = (typeof SHIPPING_TYPES)[number];

export const SHIPPING_BASE_CENTS: Record<ShippingType, number> = {
  normal: 4500,
  expresso: 12000,
  transportadora: 25000,
  maritimo: 8500,
};

export function volumeDiscountPercent(quantity: number): number {
  if (quantity >= 20) return 15;
  if (quantity >= 10) return 10;
  if (quantity >= 5) return 5;
  return 0;
}

export function lineTotalCents(unitPriceCents: number, quantity: number): number {
  const percent = volumeDiscountPercent(quantity);
  return Math.round((unitPriceCents * quantity * (100 - percent)) / 100);
}

type ShippingLine = { quantity: number; shippingType?: ShippingType | undefined };

export function shippingDiscountPercent(lines: ShippingLine[]): number {
  const eligible = lines.filter((line) => line.quantity >= 5).length;
  if (eligible >= 3) return 50;
  if (eligible === 2) return 30;
  if (eligible === 1) return 15;
  return 0;
}

export function calcShippingCents(
  mode: "unified" | "split",
  unifiedType: ShippingType | undefined,
  lines: ShippingLine[],
): number {
  const base =
    mode === "unified"
      ? SHIPPING_BASE_CENTS[unifiedType ?? "normal"]
      : lines.reduce((sum, line) => sum + SHIPPING_BASE_CENTS[line.shippingType ?? "normal"], 0);

  return Math.round((base * (100 - shippingDiscountPercent(lines))) / 100);
}