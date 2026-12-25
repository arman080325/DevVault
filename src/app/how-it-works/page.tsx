import type { Metadata } from "next";
import { HowItWorksExperience } from "@/components/how-it-works/how-it-works-experience";

export const metadata: Metadata = {
  title: "How it works — DevVault",
  description: "Follow a link from the moment you paste it to the moment it is safe in your vault.",
};

export default function HowItWorksPage() {
  return <HowItWorksExperience />;
}
