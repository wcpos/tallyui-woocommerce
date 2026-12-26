import { expect, test } from 'vitest';
import { RIGHT_SHEET, RIGHT_SHEET_XL, PHONE_PAGE, LEFT_SHEET } from '../components/sheet';
import { ORDER_SHEET } from '../components/order-detail';

test.each(Object.entries({ RIGHT_SHEET, RIGHT_SHEET_XL, PHONE_PAGE, LEFT_SHEET, ORDER_SHEET }))('%s uses fixed positioning', (_, classes) => {
  expect(classes.split(' ')).toContain('fixed');
});
