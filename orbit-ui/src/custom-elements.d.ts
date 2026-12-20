import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "orbit-sidebar": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        "active-page"?: "dashboard" | "applications" | "pdf" | "image-editor";
        "app-count"?: number;
        authenticated?: "true" | "false";
        "profile-name"?: string;
        "profile-email"?: string;
      };
    }
  }
}
