import "./tokens.css";
import "./style.css";
export const metadata = {
  title: "Marrvelous",
  icons: { icon: "/logo/app-icon.svg" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
