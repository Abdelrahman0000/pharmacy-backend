export const ONLINE_MINIMUM_SHELF_LIFE_DAYS = 30;

/**
 * Online ordering may only promise stock that survives the delivery window plus
 * the minimum shelf life, so every surface that reports available stock uses the
 * same cutoff instead of only excluding batches that are already expired.
 */
export function onlineExpiryCutoff(
  reference: Date,
  maxDeliveryMinutes: number,
): Date {
  const cutoff = new Date(reference.getTime() + maxDeliveryMinutes * 60_000);

  cutoff.setDate(cutoff.getDate() + ONLINE_MINIMUM_SHELF_LIFE_DAYS);

  return cutoff;
}

export function sumAvailableQuantity(
  inventories: { quantity: number; reservedQuantity: number }[],
): number {
  return inventories.reduce(
    (total, inventory) =>
      total + Math.max(inventory.quantity - inventory.reservedQuantity, 0),
    0,
  );
}
