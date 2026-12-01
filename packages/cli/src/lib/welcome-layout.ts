export type WelcomeLayout = {
  showLogo: boolean;
  showActions: boolean;
  showTip: boolean;
  stackActions: boolean;
  spacious: boolean;
};

export function getWelcomeLayout(width: number, height: number): WelcomeLayout {
  return {
    showLogo: height >= 20,
    showActions: height >= 16,
    showTip: height >= 22,
    stackActions: width < 92,
    spacious: height >= 28,
  };
}
