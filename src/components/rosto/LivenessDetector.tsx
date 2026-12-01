// Prova de vida do Rekognition (Face Liveness). Módulo carregado só quando a pessoa chega na câmera (lazy em
// `ProvaDeVida.tsx`): o detector traz tensorflow/mediapipe e o CSS do Amplify, que não entram no bundle de
// abertura do app.
//
// Sem Amplify Auth nem Identity Pool: o `FaceLivenessDetectorCore` recebe as credenciais temporárias de 15 min
// que a própria API emitiu (`POST /auth/rosto/liveness`), só com `rekognition:StartFaceLivenessSession`.
// Mesma abordagem de `apps/web/src/components/rosto/liveness-detector.tsx` do Nexus.
import * as React from "react";
import { FaceLivenessDetectorCore } from "@aws-amplify/ui-react-liveness";
import { ThemeProvider } from "@aws-amplify/ui-react";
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
  hintCenterFaceInstructionText:
    'Antes de começar, deixe a câmera no centro, no alto da tela, e centralize o rosto. Um oval vai aparecer: aproxime-se até encaixar nele e fique parado por alguns segundos.',
  hintFaceOffCenterText: 'O rosto está fora do oval. Centralize-o na câmera.',
  hintMoveFaceFrontOfCameraText: 'Fique de frente para a câmera',
  hintTooManyFacesText: 'Só uma pessoa na frente da câmera',
  hintFaceDetectedText: 'Rosto detectado',
  hintCanNotIdentifyText: 'Fique de frente para a câmera',
  hintTooCloseText: 'Afaste-se',
  hintTooFarText: 'Aproxime-se',
  hintConnectingText: 'Conectando…',
  hintVerifyingText: 'Verificando…',
  hintCheckCompleteText: 'Verificação concluída',
  hintIlluminationTooBrightText: 'Vá para um lugar menos iluminado',
  hintIlluminationTooDarkText: 'Vá para um lugar mais iluminado',
  hintIlluminationNormalText: 'Iluminação adequada',
  hintHoldFaceForFreshnessText: 'Fique parado',
  hintMatchIndicatorText: '50% concluído. Continue se aproximando.',
  photosensitivityWarningBodyText: 'A verificação pisca cores diferentes. Cuidado se você é sensível à luz.',
  photosensitivityWarningHeadingText: 'Aviso de sensibilidade à luz',
  photosensitivityWarningInfoText:
    'Luzes coloridas podem causar crises em pessoas com epilepsia. Cuidado se você, ou alguém da sua família, tem esse problema.',
  photosensitivityWarningLabelText: 'Mais informações sobre sensibilidade à luz',
  photosensitivyWarningBodyText: 'A verificação pisca cores diferentes. Cuidado se você é sensível à luz.',
  photosensitivyWarningHeadingText: 'Aviso de sensibilidade à luz',
  photosensitivyWarningInfoText:
    'Luzes coloridas podem causar crises em pessoas com epilepsia. Cuidado se você, ou alguém da sua família, tem esse problema.',
  photosensitivyWarningLabelText: 'Mais informações sobre sensibilidade à luz',
  retryCameraPermissionsText: 'Tentar de novo',
  recordingIndicatorText: 'Gravando',
  startScreenBeginCheckText: 'Iniciar verificação',
  tooFarCaptionText: 'Longe demais',
  tooFarAltText: 'Ilustração de um rosto no oval, com folga entre o rosto e a borda.',
  waitingCameraPermissionText: 'Aguardando você liberar a câmera.',
  errorLabelText: 'Erro',
  connectionTimeoutHeaderText: 'Tempo de conexão esgotado',
  connectionTimeoutMessageText: 'A conexão demorou demais. Tente de novo.',
  timeoutHeaderText: 'Tempo esgotado',
  timeoutMessageText: 'O rosto não encaixou no oval a tempo. Tente de novo, preenchendo o oval com o rosto.',
  faceDistanceHeaderText: 'Movimento para a frente detectado',
  faceDistanceMessageText: 'Não se aproxime da câmera enquanto conecta.',
  multipleFacesHeaderText: 'Mais de um rosto',
  multipleFacesMessageText: 'Só uma pessoa pode estar na frente da câmera ao conectar.',
  clientHeaderText: 'Erro no aplicativo',
  clientMessageText: 'A verificação falhou neste computador. Tente de novo.',
  serverHeaderText: 'Erro no servidor',
  serverMessageText: 'Não foi possível concluir a verificação. Tente de novo.',
  landscapeHeaderText: 'Use o celular em pé',
  landscapeMessageText: 'Gire o aparelho para a vertical e tente de novo.',
  portraitMessageText: 'Mantenha o aparelho na vertical.',
  tryAgainText: 'Tentar de novo',
};

export interface LivenessDetectorProps {
  sessao: LivenessResponse;
  onConcluida: () => void | Promise<void>;
  onErro: (estado: string) => void;
  onCancelada: () => void;
}

export default function LivenessDetector({ sessao, onConcluida, onErro, onCancelada }: LivenessDetectorProps) {
  React.useLayoutEffect(() => usarCssDaProvaDeVida(cssDoAmplify), []);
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
    <ThemeProvider>
      <FaceLivenessDetectorCore
        sessionId={sessao.sessionId}
        region={sessao.regiao}
        config={config}
        displayText={TEXTOS}
        onAnalysisComplete={async () => {
          await onConcluida();
        }}
        onError={(e) => onErro(e.state)}
        onUserCancel={onCancelada}
      />
    </ThemeProvider>
  );
}
