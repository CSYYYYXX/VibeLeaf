FROM sharelatex/sharelatex:6.3.4
ARG TEXLIVE_REPOSITORY=https://mirror.ctan.org/systems/texlive/tlnet
RUN tlmgr --repository "$TEXLIVE_REPOSITORY" update --self \
 && tlmgr --repository "$TEXLIVE_REPOSITORY" install \
    xcolor microtype booktabs cleveref multirow enumitem caption mathtools \
    siunitx float wrapfig preprint algorithms algorithmicx algorithm2e makecell \
    titlesec subfig placeins adjustbox etoolbox csquotes xkeyval pgf \
    ctex xecjk fandol unicode-math newtx \
 && mktexlsr \
 && kpsewhich microtype.sty && kpsewhich xcolor.sty && kpsewhich ctex.sty
