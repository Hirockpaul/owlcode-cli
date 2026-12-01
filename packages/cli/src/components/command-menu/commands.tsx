import {SUPPORTED_CHAT_MODELS} from "@owlcode/shared";
import { ThemeDialogContent, 
  SessionsDialogContent, 
  AgentsDialogContent,
  ModelsDialogContent } from "../dialogs";
import  type  {Command} from "./types";

import { performLogin } from "../../lib/oauth";
import { clearAuth } from "../../lib/auth";
import { openBillingPortal, openUpgradeCheckout } from "../../lib/upgrade";
import { getGithubConnectionSummary, openGithubAuthorization } from "../../lib/github-integration";



export const COMMANDS: Command[] = [
  {
    name: "new",
    description: "Start a new conversation",
    value: "/new",
    action: (ctx) => {
      ctx.navigate("/");
    },
  },

  {
    name: "search",
    description: "Search the public web",
    value: "/search",
  },
  {
    name: "agents",
    description: "Switch agents",
    value: "/agents",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Select Agent",
        children: <AgentsDialogContent
          currentMode={ctx.mode}
          onSelectMode={ctx.setMode}/>,
      });
    },
  },
  {
    name: "models",
    description: "Select AI model for generation",
    value: "/models",
    action: (ctx) => {
      ctx.dialog.open({
        title: "Select Model",
        children: <ModelsDialogContent
          models={SUPPORTED_CHAT_MODELS.map((model) => model.id)}
          onSelectModel={ctx.setModel}/>,
      });
    },
  },
  {
    name: "email",
    description: "Manage email with Zoye",
    value: "/email",
  },
  {
    name: "github",
    description: "Connect GitHub in your browser",
    value: "/github",
    action: async (ctx) => {
      ctx.toast.show({ message: "Opening secure GitHub authorization..." });
      try {
        await openGithubAuthorization();
        ctx.toast.show({ variant: "success", message: "Finish authorization in your browser" });
      } catch (error) {
        ctx.toast.show({
          variant: "error",
          message: error instanceof Error ? error.message : "Could not start GitHub authorization",
        });
      }
    },
  },
  {
    name: "github-status",
    description: "Check GitHub connection status",
    value: "/github-status",
    action: async (ctx) => {
      try {
        ctx.toast.show({ message: await getGithubConnectionSummary() });
      } catch (error) {
        ctx.toast.show({
          variant: "error",
          message: error instanceof Error ? error.message : "Could not check GitHub connection",
        });
      }
    },
  },

  {
    name: "sessions",
    description: "Browse past sessions",
    value: "/sessions",
     action : (ctx) => {
      ctx.dialog.open({
        title: "Sessions",
        children:<SessionsDialogContent/>,
      });
    }  
  },
  {
    name: "theme",
    description: "Change color theme",
    value: "/theme",
     action : (ctx) => {
      ctx.dialog.open ({
        title:"Select Theme",
        children: <ThemeDialogContent />
      }) 
    }   
  },
  {
  name: "login",
    description: "Sign in with your browser",
    value: "/login",
    action: async (ctx) => {
      ctx.toast.show({ message: "Opening browser to sign in..." });

      try {
        await performLogin();
        ctx.onLogin?.();
        ctx.toast.show({ variant: "success", message: "Signed in" });
      } catch (error) {
        const message = error instanceof Error 
          ? error.message 
          : "Sign in failed or timed out";

        ctx.toast.show({ variant: "error", message });
      }
    
  },
},
  {
    name: "logout",
    description: "Sign out of your account",
    value: "/logout",
     action : (ctx) => {
      ctx.toast.show({ variant: "success",message: "Signing out"});
      
    }
  },
  {
     name: "upgrade",
    description: "Buy more credits",
    value: "/upgrade",
    action: async (ctx) => {
      ctx.toast.show({ message: "Opening credits checkout..." });

      try {
        await openUpgradeCheckout();
        ctx.toast.show({
          variant: "success",
          message: "Checkout opened in browser",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to open checkout";
        ctx.toast.show({ variant: "error", message });
      }
    }
  },
  {
    name: "usage",
    description: "Open billing portal in your browser",
    value: "/usage",
    action: async (ctx) => {
      ctx.toast.show({ message: "Opening billing portal..." });

      try {
        await openBillingPortal();
        ctx.toast.show({
          variant: "success",
          message: "Billing portal opened in browser",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to open billing portal";
        ctx.toast.show({ variant: "error", message });
      }
    
    }
  },
    {
        name: "exit",
        description: "Quit the application",
        value: "/exit",
        action :(ctx) => {
            ctx.exit();
        }
    },
]
