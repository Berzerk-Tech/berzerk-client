// Prova de vida do Rekognition (Face Liveness). Módulo carregado só quando a pessoa chega na câmera (lazy em
// `ProvaDeVida.tsx`): o detector traz tensorflow/mediapipe e o CSS do Amplify, que não entram no bundle de
// abertura do app.
//
// Sem Amplify Auth nem Identity Pool: o `FaceLivenessDetectorCore` recebe as credenciais temporárias de 15 min
// que a própria API emitiu (`POST /auth/rosto/liveness`), só com `rekognition:StartFaceLivenessSession`.
// Mesma abordagem de `apps/web/src/components/rosto/liveness-detector.tsx` do Nexus.
import * as React from "react";
import { FaceLivenessDetectorCore } from "@aws-amplify/ui-react-liveness";
import { ThemeProvider, type Theme } from "@aws-amplify/ui-react";
import type { LivenessResponse } from "../../lib/authRosto";
// O pacote do liveness reempacota o CSS inteiro do Amplify UI (idêntico ao de `@aws-amplify/ui-react`); entra
// como texto e escopado (ver `amplifyCss.ts`) pra não vazar `html`/`body`/`*` pro resto do app.
import cssDoAmplify from "@aws-amplify/ui-react-liveness/styles.css?inline";
import { usarCssDaProvaDeVida } from "./amplifyCss";

type DisplayText = NonNullable<React.ComponentProps<typeof FaceLivenessDetectorCore>['displayText']>;

const TEXTOS: DisplayText = {
  cameraMinSpecificationsHeadingText: 'A câmera não atende ao mínimo',
  cameraMinSpecificationsMessageText: 'A câmera precisa ter pelo menos 320x240 e 15 quadros por segundo.',
  cameraNotFoundHeadingText: 'Câmera inacessível',
  cameraNotFoundMessageText:
    'Confira se há uma câmera ligada e se nenhum outro programa a usa. Pode ser preciso liberar a câmera nas configurações de privacidade do Windows.',
  a11yVideoLabelText: 'Câmera para a prova de vida',
  cancelLivenessCheckText: 'Cancelar',
  goodFitCaptionText: 'Bom enquadramento',
  goodFitAltText: 'Ilustração de um rosto bem encaixado no oval.',
  hintCenterFaceText: 'Centralize o rosto',
  hintCenterFaceInstructionText: 'Centralize o rosto e aproxime-se até encaixar no oval. Fique parado.',
  hintFaceOffCenterText: 'Centralize o rosto',
  hintMoveFaceFrontOfCameraText: 'Fique de frente para a câmera',
  hintTooManyFacesText: 'Só uma pessoa na frente da câmera',
  hintFaceDetectedText: 'Rosto detectado',
  hintCanNotIdentifyText: 'Fique de frente para a câmera',
  hintTooCloseText: 'Afaste-se um pouco',
  hintTooFarText: 'Aproxime o rosto',
  hintConnectingText: 'Conectando…',
  hintVerifyingText: 'Conferindo…',
  hintCheckCompleteText: 'Pronto',
  hintIlluminationTooBrightText: 'Muita luz. Vá para um lugar mais escuro',
  hintIlluminationTooDarkText: 'Pouca luz. Vá para um lugar mais claro',
  hintIlluminationNormalText: 'Luz boa',
  hintHoldFaceForFreshnessText: 'Fique parado',
  hintMatchIndicatorText: 'Metade do caminho. Continue se aproximando.',
  photosensitivityWarningBodyText: 'A tela vai piscar em cores por alguns segundos.',
  photosensitivityWarningHeadingText: 'Luzes piscando',
  photosensitivityWarningInfoText:
    'Luzes coloridas podem causar crises em pessoas com epilepsia. Se for o seu caso, não continue.',
  photosensitivityWarningLabelText: 'Mais informações sobre luzes piscando',
  photosensitivyWarningBodyText: 'A tela vai piscar em cores por alguns segundos.',
  photosensitivyWarningHeadingText: 'Luzes piscando',
  photosensitivyWarningInfoText:
    'Luzes coloridas podem causar crises em pessoas com epilepsia. Se for o seu caso, não continue.',
  photosensitivyWarningLabelText: 'Mais informações sobre luzes piscando',
  retryCameraPermissionsText: 'Tentar de novo',
  recordingIndicatorText: 'Gravando',
  startScreenBeginCheckText: 'Começar',
  tooFarCaptionText: 'Longe demais',
  tooFarAltText: 'Ilustração de um rosto no oval, com folga entre o rosto e a borda.',
  waitingCameraPermissionText: 'Libere a câmera para continuar.',
  errorLabelText: 'Erro',
  connectionTimeoutHeaderText: 'Conexão demorou demais',
  connectionTimeoutMessageText: 'A conexão demorou demais. Tente de novo.',
  timeoutHeaderText: 'Tempo esgotado',
  timeoutMessageText: 'O rosto não encaixou no oval a tempo. Tente de novo, preenchendo o oval com o rosto.',
  faceDistanceHeaderText: 'Você se aproximou demais',
  faceDistanceMessageText: 'Não chegue perto da câmera enquanto conecta.',
  multipleFacesHeaderText: 'Mais de um rosto',
  multipleFacesMessageText: 'Só uma pessoa na frente da câmera.',
  clientHeaderText: 'Erro no aplicativo',
  clientMessageText: 'A verificação falhou neste computador. Tente de novo.',
  serverHeaderText: 'Erro no servidor',
  serverMessageText: 'Não foi possível concluir a verificação. Tente de novo.',
  landscapeHeaderText: 'Use o aparelho em pé',
  landscapeMessageText: 'Gire o aparelho para a vertical e tente de novo.',
  portraitMessageText: 'Mantenha o aparelho na vertical.',
  tryAgainText: 'Tentar de novo',
};

/**
 * Tema do detector: cada token aponta pras variáveis do app (`index.css`), então acompanha claro/escuro sozinho.
 * Vale só dentro do `[data-amplify-theme]` que o `ThemeProvider` cria; nada vaza pro resto do app.
 */
const v = (nome: string) => ({ value: `var(${nome})` });
const TEMA_BERZERK: Theme = {
  name: 'berzerk',
  tokens: {
    colors: {
      background: { primary: v('--bg-card'), secondary: v('--bg-input'), disabled: v('--bg-input') },
      font: {
        primary: v('--text'),
        secondary: v('--text-secondary'),
        tertiary: v('--text-muted'),
        disabled: v('--text-faint'),
        inverse: v('--accent-text'),
        error: v('--danger-text'),
        success: v('--success-text'),
        warning: v('--warning-text'),
        info: v('--info-text'),
        interactive: v('--text'),
      },
      border: { primary: v('--border-strong'), secondary: v('--border'), focus: v('--border-focus'), error: v('--danger-border') },
      brand: {
        primary: {
          10: v('--bg-input'),
          20: v('--bg-input'),
          40: v('--border-strong'),
          60: v('--text-secondary'),
          80: v('--accent'),
          90: v('--accent-hover'),
          100: v('--accent'),
        },
      },
    },
    fonts: { default: { variable: v('--font-sans'), static: v('--font-sans') } },
    radii: { small: { value: '10px' }, medium: { value: '12px' }, large: { value: '14px' } },
  },
};

/** Botão cancelar no estilo dos botões secundários do app (o do Amplify é branco com texto ciano). */
const CSS_EXTRA = `
.amplify-liveness-cancel-button {
  background-color: var(--bg-input);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  font-weight: 600;
}
.amplify-liveness-cancel-button:hover {
  background-color: var(--bg-card-hover);
}
`;

export interface LivenessDetectorProps {
  sessao: LivenessResponse;
  onConcluida: () => void | Promise<void>;
  onErro: (estado: string) => void;
  onCancelada: () => void;
}

export default function LivenessDetector({ sessao, onConcluida, onErro, onCancelada }: LivenessDetectorProps) {
  React.useLayoutEffect(() => usarCssDaProvaDeVida(cssDoAmplify + CSS_EXTRA), []);
  // Mesmas credenciais durante a sessão: a API as emitiu (15 min) e a sessão é de uso único.
  const credentialProvider = React.useCallback(
    async () => ({
      accessKeyId: sessao.credenciais.accessKeyId,
      secretAccessKey: sessao.credenciais.secretAccessKey,
      sessionToken: sessao.credenciais.sessionToken,
      expiration: new Date(sessao.credenciais.expiraEm),
    }),
    [sessao],
  );
  const config = React.useMemo(() => ({ credentialProvider }), [credentialProvider]);

  return (
    <ThemeProvider theme={TEMA_BERZERK}>
      <FaceLivenessDetectorCore
        sessionId={sessao.sessionId}
        region={sessao.regiao}
        config={config}
        displayText={TEXTOS}
        // A tela inicial da AWS some: quem decide se avisa das luzes é o `ProvaDeVida`, antes de montar isto.
        disableStartScreen
        onAnalysisComplete={async () => {
          await onConcluida();
        }}
        onError={(e) => onErro(e.state)}
        onUserCancel={onCancelada}
      />
    </ThemeProvider>
  );
}
