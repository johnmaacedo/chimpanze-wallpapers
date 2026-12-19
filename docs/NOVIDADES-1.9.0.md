## Chimpanzé Wallpapers 1.9.0

**Mais leve e mais rápido.** Esta versão traz também o modo seguro novo da 1.8.1, que ainda não tinha sido publicado.

### Desempenho
- Abre mais rápido: a janela carrega só a página Monitores, e Galeria, Editor, Upscale e Ajustes são carregados em segundo plano logo depois.
- Os arquivos de imagem são lidos sem travar o app (antes a leitura de um wallpaper 4K ou de muitas miniaturas segurava o processo principal, e era daí que vinham os engasgos).
- O estado do app é enviado para a janela uma vez só, mesmo quando várias coisas mudam juntas, e nada é calculado com a janela fechada na bandeja.
- A IA de profundidade só roda quando o efeito 3D está ligado. Com ele desligado, nenhum modelo de IA é aberto na inicialização.
- A música do wallpaper toca com o vídeo do YouTube na menor qualidade enquanto o tocador está escondido (só o som importa), o que economiza CPU, GPU e memória.
- Corrigido: o Windows entregava cada tela duas vezes, então o app contava o dobro de monitores e refazia a detecção, salvava as configurações e recriava o menu da bandeja a cada 3 segundos.
- As verificações de IA em segundo plano (modo seguro e profundidade) rodam em prioridade baixa, então jogos e a área de trabalho não engasgam.

### Janela e páginas
- Galeria, Upscale e Ajustes ficam guardados depois de abertos: voltar para eles é instantâneo e mantém a rolagem, os filtros e a seleção.
- Na Galeria, apagar, mover, editar ou fazer upscale de um wallpaper não volta mais para o início da página.
- A janela agora é uma janela normal do Windows: redimensionar, maximizar, encaixar nas bordas e minimizar ficam fluidos e usam as animações do próprio Windows.
- A troca de páginas usa uma animação curta e leve.

### Modo seguro
- Ligar e desligar ficou rápido: as listas usam o tamanho e a data que acabaram de ler, sem consultar o disco de novo para cada imagem.
- Ao desligar, a verificação em segundo plano para na hora.
- Da 1.8.1: dois níveis (Sugestivo ou Só nudez explícita) com o detector Freepik, e imagens ainda não verificadas ficam escondidas até a verificação.

### Mudanças de recursos
- O efeito 3D (profundidade/paralaxe) vem **desligado** para todos. Para usar, ligue em Monitores → Profundidade 3D (ou Ctrl+Shift+D).
- O piscar dos olhos foi removido.
