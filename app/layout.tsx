import "./globals.css";
export const metadata = { title: "NIVARA – Care. Anytime.", description: "AI receptionist for Indian businesses" };
export default function Layout({ children }: { children: React.ReactNode }) {
  // Read on the server when the site is built. No number, no button.
  const number = process.env.WHATSAPP_BOOKING_NUMBER?.replace(/\D/g, "");
  return <html lang="en"><body>{children}
    {number && <a href={`https://wa.me/${number}?text=Hi`} target="_blank" rel="noopener noreferrer"
      className="fixed bottom-4 left-4 z-50 rounded-full bg-[#128C7E] px-5 py-3 font-semibold text-white shadow-lg hover:bg-[#075E54]">
      Book on WhatsApp</a>}
  </body></html>;
}
