// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { auditValue, supplierMoney } from '@/live/domains/billing/pricing-audit';

test('供应商成本保留原币种与零值，未知金额和未知币种不可作为零', () => {
  expect(supplierMoney('0', 'USD')).toBe('0 USD');
  expect(supplierMoney('1.25', 'CNY')).toBe('1.25 CNY');
  expect(supplierMoney(null, 'USD')).toBe('未知');
  expect(supplierMoney('1', null)).toBe('未知');
});

test("核对数字缺失显示未知并保留真实零", () => {
  expect(auditValue(null)).toBe("未知");
  expect(auditValue(undefined)).toBe("未知");
  expect(auditValue(0)).toBe("0");
  expect(auditValue("0")).toBe("0");
});
