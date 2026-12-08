import type { Product } from './product.interface';

export interface CartItem {
  readonly productId: string;
  readonly quantity: number;
}

export type CartIssue = 'pending' | 'missing' | 'unavailable' | 'money' | null;
export interface CartLine extends CartItem {
  readonly product: Product | undefined;
  readonly display: Readonly<{ name: string; image: string }> | undefined;
  readonly issue: CartIssue;
  readonly unitPriceCents: number | null;
  readonly lineSubtotalCents: number | null;
}
