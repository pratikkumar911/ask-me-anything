import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Ask your documents',
  description: 'Upload your documents and get answers that show exactly where they came from.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
