// Run this expression in a browser console on the app after its stylesheet loads.
// Uses real layout: DOM mocks cannot detect changes in inline grid baselines.
(async () => {
  await document.fonts.ready;
  const fixture = document.createElement('section');
  fixture.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none';
  document.body.append(fixture);
  let checks = 0;
  try {
    for (const width of [320, 768, 1000]) {
      for (const size of [32, 62]) {
        for (const length of [4, 14]) {
          fixture.style.width = `${width}px`;
          fixture.innerHTML = '<div class="prompt"><span>If your heart’s on the </span>'
            + '<span class="slot-word">' + '<span class="letter-slot"></span>'.repeat(length)
            + '</span><span>, you could take mine</span></div><button>Play line</button>';
          fixture.querySelector('.prompt').style.fontSize = `${size}px`;
          const slots = [...fixture.querySelectorAll('.letter-slot')];
          const measure = () => [...fixture.querySelectorAll('.prompt, span, button')].map(element => {
            const rect = element.getBoundingClientRect();
            return [rect.x, rect.y, rect.width, rect.height];
          });
          const initial = measure();
          const states = [
            ['a', 'is-mismatch'], ['ag', 'is-match'],
            ['a'.repeat(length), 'is-match'], ['a', 'is-mismatch'], ['', ''],
          ];
          for (const [text, state] of states) {
            slots.forEach((slot, index) => {
              slot.textContent = text[index] ?? '';
              slot.className = `letter-slot ${text[index] ? state : ''}`;
            });
            const actual = measure();
            const delta = Math.max(...actual.flatMap((rect, index) =>
              rect.map((value, axis) => Math.abs(value - initial[index][axis]))));
            if (delta > 0.1) {
              throw new Error(`Layout moved ${delta}px: width=${width}, font=${size}, slots=${length}, input=${text}`);
            }
            checks += 1;
          }
        }
      }
    }
    return { checks, result: 'No layout movement while typing or deleting.' };
  } finally {
    fixture.remove();
  }
})();
