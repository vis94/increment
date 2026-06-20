// The attendee account section lives on the buyer surface (one identity, two surfaces): it shares
// the buyer nav/footer from the (buyer) layout. Now on the buyer design system (was legacy plain-CSS).
export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-[1000px] px-6 py-10 sm:px-[50px]">{children}</main>
  );
}
