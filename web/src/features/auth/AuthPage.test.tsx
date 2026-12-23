import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import "@/lib/i18n";
import { AuthPage } from "./AuthPage";

function renderWith(instance: { initialized: boolean; open_registration: boolean }) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthPage instance={instance} />
    </QueryClientProvider>,
  );
}

describe("AuthPage", () => {
  it("offers administrator setup on a fresh installation", () => {
    renderWith({ initialized: false, open_registration: false });
    expect(screen.getByRole("heading", { name: "Set up Kanban Craft" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create administrator account" })).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("shows invite-only sign-in once initialised", () => {
    renderWith({ initialized: true, open_registration: false });
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByText("Registration on this installation is by invitation only.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });

  it("links to registration when it is open", () => {
    renderWith({ initialized: true, open_registration: true });
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });
});
