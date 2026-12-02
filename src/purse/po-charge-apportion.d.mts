import type { Data } from './types';
export function apportionSupplied(amount: number, weights: number[]): number[];
export function purchaseChargeParts(request: Data): { charges: Data[]; apportioned: number[][] };
