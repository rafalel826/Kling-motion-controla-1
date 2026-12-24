import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Motion Transfer",
  description:
    "Transfer motion from a reference video onto a character image.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased selection:bg-indigo-500/30 selection:text-indigo-200">
        {children}
      </body>
    </html>
  );
}
