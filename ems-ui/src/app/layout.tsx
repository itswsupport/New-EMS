import type { Metadata } from "next";
import { Exo } from "next/font/google";
import Sidebar from "@/components/Sidebar";
import { PlantProvider } from "@/components/PlantContext";
import MuiProvider from "@/components/MuiProvider";
import { getSelectedPlant } from "@/lib/plant";
import "./globals.css";

// Same face, weights and variable name as payroll-ui.
const exo = Exo({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  display: "swap",
  variable: "--font-exo",
});

/** Title follows the selected plant, so it is never pinned to one plant's name. */
export async function generateMetadata(): Promise<Metadata> {
  const { config } = await getSelectedPlant();
  const tenant = config?.tenantName ?? "Rucha Engineers";
  const title = config?.name ? `EMS — ${tenant}, ${config.name}` : `EMS — ${tenant}`;
  return { title, description: "Energy monitoring for RISH LM1360 meters" };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { plant, plants, config } = await getSelectedPlant();
  const tenantName = config?.tenantName ?? "Rucha Engineers";

  return (
    <html lang="en" className={exo.variable}>
      <body className={`${exo.className} antialiased flex h-screen overflow-hidden`}>
        <MuiProvider>
          <Sidebar tenantName={tenantName} />
          <main className="flex-1 overflow-y-auto bg-secondary">
            <div className="mx-auto max-w-[1680px] px-5 pb-14">
              <PlantProvider plants={plants} selected={plant}>
                {children}
              </PlantProvider>
            </div>
          </main>
        </MuiProvider>
      </body>
    </html>
  );
}
