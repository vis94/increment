// The attendee account section lives on the buyer surface now (one identity, two surfaces): it
// shares the buyer nav/footer from the (buyer) layout. The page bodies are still the legacy
// plain-CSS UI, so we wrap them in `.container` to keep their original sizing/spacing until the
// account screens get the design-system pass (W2 my-tickets/QR). `paddingTop` replaces the spacing
// the old legacy nav used to provide.
export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="container" style={{ paddingTop: '2rem' }}>
      {children}
    </main>
  );
}
