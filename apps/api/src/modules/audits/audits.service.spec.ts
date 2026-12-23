import { validateCount } from './audits.service';

describe('Physical audit validation', () => {
  it.each([0, 5, 15])('requires an explanation for %i against ten', qty => {
    expect(() => validateCount(10, qty, ' ')).toThrow();
    expect(() => validateCount(10, qty, 'Checked twice')).not.toThrow();
  });
  it('accepts a matching count without a reason', () => expect(() => validateCount(0,0,'')).not.toThrow());
  it.each([-1, 0.5, NaN])('rejects invalid packet count %i', qty => expect(() => validateCount(10, qty,'missing')).toThrow());
});
