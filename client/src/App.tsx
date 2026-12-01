import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/talhoes" component={Home} />
      <Route path="/ocorrencias" component={Home} />
      <Route path="/manejos" component={Home} />
      <Route path="/tarefas" component={Home} />
      <Route path="/financeiro" component={Home} />
      <Route path="/safras" component={Home} />
      <Route path="/biblioteca" component={Home} />
      <Route path="/assistente" component={Home} />
      <Route path="/relatorios" component={Home} />
      <Route path="/administracao" component={Home} />
      <Route path="/lixeira" component={Home} />
      <Route component={NotFound} />
    </Switch>
  );
}

export default function App() {
  return <ErrorBoundary><ThemeProvider defaultTheme="light" switchable><TooltipProvider><Toaster /><Router /></TooltipProvider></ThemeProvider></ErrorBoundary>;
}
