// Every signed 54-bit pattern occurs in the low bits of a finite binary64
// (set the ten high bits to zero). Use those bits as unconstrained integers.
// Sign extension before addition leaves room for the full mathematical sum.
const operand = x => `((_ sign_extend 1) ((_ extract 53 0) (fp.to_ieee_bv ${x})))`
const limit = `(_ bv${Number.MAX_SAFE_INTEGER} 55)`
const safe = x => `(and (bvsle (bvneg ${limit}) ${x}) (bvsle ${x} ${limit}))`

// IEEE-754 finite addition rounds the exact sum once. If rounding down and
// up coincide, their common value is the integer itself. Check RNE against
// both bounds for the inputs and result. This proves numeric equality only
// (either zero sign), with the safe range required at every fold step.
const exact = x => `(= ((_ to_fp 11 53) RTN ${x}) ((_ to_fp 11 53) RTP ${x}) ((_ to_fp 11 53) RNE ${x}))`

export function exactSumClaims() {
  return [{
    name: 'js.exactSafeIntegerSum',
    variables: { x: 'Float64', y: 'Float64' },
    actual: `(let ((a ${operand('x')}) (b ${operand('y')}))
      (let ((s (bvadd a b)))
        (=> (and ${safe('a')} ${safe('b')} ${safe('s')})
            (and ${exact('a')} ${exact('b')} ${exact('s')}))))`,
    expected: 'true',
  }, {
    name: 'js.subtractOneAsAddition',
    variables: { x: 'Float64' },
    actual: '(fp.sub RNE x ((_ to_fp 11 53) RNE (_ bv1 55)))',
    expected: '(fp.add RNE x ((_ to_fp 11 53) RNE (bvneg (_ bv1 55))))',
  }]
}
