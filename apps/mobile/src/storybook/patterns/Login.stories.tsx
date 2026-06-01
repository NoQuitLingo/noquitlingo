import { LoginStorySurface } from "../../features/auth/LoginStorySurface";

const meta = {
  title: "Patterns/Mobile/Login",
};

export default meta;

const savedAccounts = [
  { id: "account-1", email: "admin@test.com", backendBaseUrl: "https://api.lumoralingo.local", active: true },
  { id: "account-2", email: "learner@example.com", backendBaseUrl: "https://staging.lumoralingo.local" },
];

export const NormalLogin = {
  render: () => <LoginStorySurface email="admin@test.com" password="111admin@test.com" />,
};

export const AddAccountMode = {
  render: () => <LoginStorySurface mode="add-account" email="second@example.com" password="" savedAccounts={savedAccounts} />,
};

export const ConnectionErrorPanel = {
  render: () => (
    <LoginStorySurface
      email="learner@example.com"
      password="secret-password"
      connectionOpen
      backendOverrideEnabled
      backendBaseUrl="https://mobile-lab.invalid"
      connectionError="Invalid backend URL. Use an origin like https://your-domain.com"
    />
  ),
};

export const SavedAccountsList = {
  render: () => <LoginStorySurface savedAccounts={[...savedAccounts, { id: "account-3", email: "work@example.com", backendBaseUrl: "https://work.lumoralingo.local", switching: true }]} savedAccountsOpen />,
};
