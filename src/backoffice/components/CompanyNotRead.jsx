/**
 * A stock screen when the company could not be read (5.12.318): it says so and offers Try again. It used to fall
 * back, without a word, to the older one site screens, so a person lost half their tools and could not know why.
 */
import { useStockScope } from '../StockScope';
import { Btn, uiSv as ui } from '../sections/stock/stockUi';

export default function CompanyNotRead() {
  const sc = useStockScope();
  return (
    <div style={ui.page}>
      <div role="alert" style={{ ...ui.card, padding: 24, maxWidth: 560 }}>
        <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--t1)', marginBottom: 6 }}>Your stock could not be loaded</div>
        <div style={{ fontSize: 17, color: 'var(--t2)', lineHeight: 1.5, marginBottom: 16 }}>The connection was too slow or dropped. Nothing is lost.</div>
        <Btn kind="primary" onClick={() => sc.reload?.()}>Try again</Btn>
      </div>
    </div>
  );
}
