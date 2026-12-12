// The approved animated Perry the Platypus (vector rig). Plain ES module, typed by rig.d.ts; the drawing is the string below.
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 312 312" role="img" aria-label="Perry the Platypus" class="perry">
<style>
.perry{--ink:var(--perry-ink,#17131a);--fur:var(--perry-fur,#24aaa7);--gold:var(--perry-bill,#ffb035);--rim:var(--perry-rim,#9d4a17);--felt:var(--perry-hat,#77421f);--tail:var(--perry-tail,#ffa56a);--grid:var(--perry-grid,#b95f2b);fill:var(--fur);stroke:var(--ink);stroke-width:1.65;stroke-linejoin:round;stroke-linecap:round;overflow:hidden}
.perry *{transform-box:view-box;transform-origin:var(--pivot,148px 210px)}
.perry .detail{stroke-width:1.32}
:where(.perry) .hidden{opacity:0}
.perry .white{fill:#fffdf7}
.perry .pupil{fill:#553322}
.perry .shine{fill:white;stroke:none}

.perry .brow{fill:none;stroke-width:1.8}
</style>
<defs>
  <g id="new-year-star" fill="#ffd45c" stroke="#60361e" stroke-width="1.4">
   <path d="M0 -10L3 -3L10 -3L5 2L6 9L0 5L-6 9L-5 2L-10 -3L-3 -3Z"/>
  </g>
  <!-- Clip only the buried shoulder caps, in torso space, outside the moving limb. -->
  <clipPath id="knuckles"><path d="M127 127H147L156 138L148 141L148 151H127Z"/></clipPath>
  <clipPath id="file-grip"><path d="M60 111H93L98 138H100L101 145H121V180H60Z"/></clipPath>
  <clipPath id="left-join"><path d="M0 0H114.4V102C117.1 127 116.1 171 113.1 192V246H0Z"/></clipPath>
  <clipPath id="right-join"><path d="M180.9 0H280V246H179.9V192Q180.9 158 180.9 104Z"/></clipPath>
  <clipPath id="chin-join"><path d="M150 78H250V184H181V121H174V113H150Z"/></clipPath>
  <clipPath id="eye-l"><ellipse cx="142" cy="72" rx="14.6" ry="10.4"/></clipPath>
  <clipPath id="eye-r"><ellipse cx="180" cy="71" rx="12.6" ry="9.8"/></clipPath>
  <clipPath id="face"><path d="M113 66Q113 49 148 49Q183 49 183 65V108H114Z"/></clipPath>
  <clipPath id="pet-face"><path d="M154 116Q183 111 211 115Q224 117 224 156L221 171H154Z"/></clipPath>
</defs>
<g transform="translate(27 34)">
<g class="landing" style="--pivot:148px 244px">
 <g class="pendulum" style="--pivot:146px 25px">
 <g class="swing" style="--pivot:146px 25px">
  <g class="acting" style="--pivot:148px 135px">
  <g class="agent" style="--pivot:148px 228px">
  <g class="lean" style="--pivot:148px 222px">
  <g class="breath" style="--pivot:148px 230px">
   <g class="body" style="--pivot:148px 228px">
  <g class="tail" style="--pivot:120px 181px">
   <g class="sway">
    <path fill="var(--tail)" d="M123 201Q92 178 49 147C37 138 41 131 53 126Q69 119 82 120C92 120 101 136 129 163Z"/>
    <path fill="#e37c40" stroke="none" d="M43.7 135Q52 140 117 188L116 193Q91 176 49 145Q43 140 43.7 135"/>
    <path class="detail" fill="none" stroke="var(--grid)" d="M44 134Q62 128 98 137M57 150Q85 145 111 154M78 165Q96 163 114 166M86 122Q68 137 64 156M99 137Q85 152 81 168M110 153Q99 165 97 180"/>
   </g>
  </g>
  <g fill="var(--gold)" stroke="#8d4028">
   <g class="left-foot" style="--pivot:117px 230px">
    <path d="M115 228Q103 232 89 241Q96 241 97 247Q105 245 112 248Q121 241 125 233L122 229Z"/>
   </g>
   <g class="right-foot" style="--pivot:176px 227px">
    <path d="M175 222L168 231Q178 239 193 243Q195 239 203 240Q202 235 209 234Q201 229 179 224Z"/>
   </g>
  </g>
    <g class="kicks hidden">
     <g class="kick-l" style="--pivot:123px 187px">
      <path fill="var(--gold)" stroke="#8d4028" d="M115 228L105 251Q113 249 120 254L131 249L128 229Z"/>
      <path data-fur="" class="thigh" d="M112 179Q103 202 114 234Q119 239 130 234L137 181Q128 171 112 179Z"/>
     </g>
     <g class="kick-r" style="--pivot:170px 187px">
      <path fill="var(--gold)" stroke="#8d4028" d="M164 228L162 248L172 254L179 250L190 251L176 229Z"/>
      <path data-fur="" class="thigh" d="M156 180L162 234Q169 239 178 233Q189 201 180 178Q167 171 156 180Z"/>
     </g>
     <path data-fur="" class="pelvis" stroke="none" d="M112 173L111 192Q125 204 146 204Q168 204 182 192L181 173"/>
     <path fill="none" d="M132 202Q145 205 160 202"/>
    </g>
    <path data-fur="" class="torso" d="M111 192C114 171 115 127 112.3 102L112 97L183 97V104Q183 158 182 192"/>
    <g class="hips">
     <path data-fur="" d="M112 181L111 190C99 208 101 217 112 231Q115 235 121 232Q120 221 129 215Q147 209 168 211Q176 215 172 228Q178 232 182 227C198 213 194 204 181 185L181 179"/>
     <path d="M110 193L113 187M180 191L181 183M125 218L130 213M164 211L174 212" fill="none" class="detail"/>
    </g>
   <g class="arms" style="--pivot:147px 133px">
    <g class="folded" style="--pivot:147px 137px">
     <path id="far-arm" data-fur="" d="M183 118Q193 129 198 143C204 160 181 157 160 150L149 143Q143 151 140 145C137 149 130 147 135 139C131 142 127 139 132 134Q138 126 146 131L156 139L178 140L164 135L164 119Z" pathLength="100" stroke-dasharray="71 100"/>
     <path data-fur="" d="M120 139C134 158 141 164 154 156L176 141L187 142Q183 130 172 134L149 142L128 121Q116 120 120 139Z" pathLength="100" stroke-dasharray="84 100"/>
     <use href="#far-arm" clip-path="url(#knuckles)"/>
     <path fill="none" d="M135 140Q137 136 141 135M140 146Q142 141 147 139M148 144L157 139"/>
    </g>
    <g clip-path="url(#left-join)">
     <g class="relaxed hidden" style="--pivot:122px 132px">
      <path data-fur="" d="M130 113C109 115 90 148 87 171C82 176 80 183 82 190Q83 194 86 193Q88 198 92 195C95 199 99 197 98 193Q96 187 98 182C101 190 108 189 104 182Q103 175 97 171C100 157 113 143 133 138Z"/>
      <path fill="none" class="detail" d="M86 193Q84 187 87 182M92 195Q90 189 92 183"/>
     </g>
    </g>
    <g clip-path="url(#right-join)">
     <g class="loose hidden" style="--pivot:175px 132px">
      <path data-fur="" d="M167 113C188 115 207 148 210 171C215 176 217 183 215 190Q214 194 211 193Q209 198 205 195C202 199 198 197 199 193Q201 187 199 182C196 190 189 189 193 182Q194 175 200 171C197 157 184 143 164 138Z"/>
      <path fill="none" class="detail" d="M211 193Q213 187 210 182M205 195Q207 189 205 183"/>
     </g>
    </g>
    <g class="open hidden">
    <g clip-path="url(#left-join)">
     <g class="spread-l" style="--pivot:122px 132px">
      <path data-fur="" d="M131 114C107 116 94 137 80 160L69 162C61 164 63 170 72 168L65 174C60 179 65 183 70 179L78 173L75 181C73 187 80 188 82 182L86 173C95 176 97 171 90 166Q111 140 133 140Z"/>
     </g>
    </g>
    <g clip-path="url(#right-join)">
     <g class="spread-r" style="--pivot:175px 132px">
      <path data-fur="" d="M166 114C190 116 203 137 217 160L228 162C236 164 234 170 225 168L232 174C237 179 232 183 227 179L219 173L222 181C224 187 217 188 215 182L211 173C202 176 200 171 207 166Q186 140 164 140Z"/>
     </g>
    </g>
    </g>
    <g class="file hidden" style="--pivot:122px 132px">
     <path fill="#db782c" d="M106 178L96 123Q95 118 100 117L124 114L133 121L163 118Q167 117 168 122L174 174Z"/>
     <g class="evidence" style="--pivot:137px 163px">
      <path fill="#fffcdf" d="M107 123L159 111L169 165L119 176Z"/>
      <path fill="none" stroke-width="3" stroke="#a75b39" d="M115 128L143 122M117 134L133 131"/>
      <path fill="#cb4231" stroke="none" d="M148 125L163 122L165 130L150 133Z"/>
     </g>
     <path fill="#ffd15b" d="M105 182L101 138L172 130L176 172Q177 178 172 179L110 187Q106 187 105 182Z"/>
     <path fill="#ef9632" stroke="none" d="M106 179L175 171L174 177L107 185Z"/>
     <g class="print" style="--pivot:137px 158px" fill="#64351e" stroke="none">
      <path d="M130 159Q135 148 142 157L149 164Q153 172 142 170Q139 169 134 172Q123 174 127 164Z"/>
      <ellipse cx="124" cy="156" rx="3.2" ry="4.4"/><ellipse cx="132" cy="149" rx="3.3" ry="4.6"/>
      <ellipse cx="141" cy="148" rx="3.3" ry="4.6"/><ellipse cx="149" cy="153" rx="3.2" ry="4.4"/>
     </g>
     <path clip-path="url(#file-grip)" data-fur="" d="M115 120Q83 125 85 151Q86 170 101 171L115 170Q121 166 116 162Q122 158 116 154Q122 149 114 146L101 146Q104 141 109 139L130 138L131 117Z" pathLength="100" stroke-dasharray="67 100"/>
     <path fill="none" d="M107 154H116M108 162H116"/>
    </g>
   </g>
   <g class="head" style="--pivot:148px 114px">
    <g class="nod" style="--pivot:148px 105px">
     <path class="back-brim" style="--pivot:148px 55px" fill="#542d20" d="M119 78C90 74 74 62 85 55C95 48 129 49 154 49L184 52L176 65Z"/>
     <path data-fur="" class="skull" d="M111 60Q143 47 185 58L183 108H112.5L111 60Z" stroke="none"/>
     <path fill="none" d="M112.5 108L111 60M185 58L183 108"/>

     <g clip-path="url(#face)" class="mask">
     <g class="fit" style="--pivot:159px 72px;transform:translate(-11px,1px) scale(.92,.98)">
     <g class="eyes" style="--pivot:156px 72px" stroke-width="1.55">
      <g class="left-eye" style="--pivot:142px 72px">
       <g class="aperture">
        <path class="white" d="M128 67A14.6 10.4 0 1 0 156 67"/><path class="white arch hidden" d="M128 67A14.6 10.4 0 0 1 156 67"/>
        <g clip-path="url(#eye-l)">
         <g class="pupil"><circle cx="145" cy="70" r="5.8"/><ellipse class="shine" cx="143" cy="69" rx="2" ry="1.4"/></g>
         <path data-fur="" class="upper" d="M115 69Q141 64 165 70V42H115Z"/>
         <path data-fur="" class="lower" d="M123 87Q141 85 159 87V96H123Z"/>
        </g>
       </g>
       <path class="closed hidden" fill="none" d="M130 72Q141 80 153 75"/>
       <path class="brow" d="M125 67.5Q140 65 159 69L158 65"/>
      </g>
      <g class="right-eye" style="--pivot:180px 71px">
       <g class="aperture">
        <path class="white" d="M168 67A12.6 9.8 0 1 0 192 67"/><path class="white arch hidden" d="M168 67A12.6 9.8 0 0 1 192 67"/>
        <g clip-path="url(#eye-r)">
         <g class="pupil"><circle cx="177.5" cy="69" r="5.5"/><ellipse class="shine" cx="176" cy="68.5" rx="1.9" ry="1.3"/></g>
         <path data-fur="" class="upper" d="M159 70Q180 64 202 68V42H159Z"/>
         <path data-fur="" class="lower" d="M165 86Q180 84 196 86V96H165Z"/>
        </g>
       </g>
       <path class="closed hidden" fill="none" d="M170 75Q181 79 191 71"/>
       <path class="brow" d="M166 65L167 69Q180 65 194 67"/>
      </g>
     </g>
     </g>
     </g>
     <g fill="#bc3440" style="display:var(--perry-scarf,none)">
      <path d="M117 111Q106 126 104 146L119 150Q120 132 129 117Z"/>
      <path fill="none" stroke="#ffcf88" stroke-width="3" d="M106 139L118 142"/>
      <path d="M111 103Q148 112 184 103L185 116Q151 126 111 117Q107 110 111 103Z"/>
      <path fill="#d84949" d="M110 104Q117 100 124 108L120 120Q109 121 108 115Z"/>
     </g>
     <g class="muzzle" style="--pivot:155px 99px;transform:translateX(-6px) scaleX(.96)">
     <g class="bill" style="--pivot:155px 99px" stroke="var(--rim)">
      <path class="lower-bill" style="--pivot:146px 97px" fill="var(--gold)" d="M141 96C133 105 149 111 167 106Q178 103 184 97L166 91Z"/>
      <path fill="var(--gold)" d="M140 103C133 94 151 92 156 86C160 81 162 74 166 75Q169 75 171 87C193 83 210 88 211 94Q211 101 185 98L176 97Q157 95 146 101" />
      <path class="detail" d="M166 90Q168 88 174 87" fill="none"/>
      <path class="smile hidden" stroke-width="3" stroke="var(--gold)" fill="var(--gold)" d="M144 98Q162 91 179 97L170 102L147 104Z"/>
      <path class="smile hidden" fill="none" d="M145 98Q147 95 150 96M148 96Q155 105 179 97"/>
     </g>
     </g>
     <g id="fedora" class="fedora" style="--pivot:148px 55px">
      <g class="hat-lag" style="--pivot:148px 48px">
       <path fill="var(--felt)" d="M112 49C115 20 117 23 133 26C146 16 160 6 165 9Q174 14 181 44L155 48Z"/>
       <path fill="none" class="detail" d="M130 30L138 22"/>
      </g>
      <path class="band" fill="#100f10" d="M111 60Q143 47 185 58L180 38Q148 30 111 48Z"/>
      <use href="#new-year-star" x="130" y="41" style="display:var(--perry-star,none)"/>
      <path class="brim" style="--pivot:111px 58px" fill="var(--felt)" d="M111 52Q142 42 181 48Q200 52 215 53Q193 64 163 60Q136 54 111 62Z"/>
      <path stroke="none" fill="#542d20" d="M94 55Q108 50 130 54L108 62L94 63Z"/>
      <path fill="none" d="M103 64Q121 56 143 58M111 52Q128 53 144 58"/>
     </g>
     <path class="sweat hidden" fill="#91daff" stroke="#254d64" d="M99 69Q78 94 98 97Q115 97 99 69Z"/>
    </g>
   </g>
   <g clip-path="url(#right-join)">
    <g class="detective hidden" style="--pivot:175px 132px">
     <path data-fur="" d="M163 120Q188 118 206 159L206 151Q196 146 201 141Q197 133 204 133Q207 128 213 132Q220 129 222 136Q229 142 220 151C224 169 219 177 206 172Q187 147 164 143Z"/>
     <path fill="none" d="M213 132L212 139M222 136L220 140M204 133L213 141Q216 148 205 146"/>
    </g>
   </g>
   <g class="glass hidden" style="--pivot:175px 132px">
    <g class="lens" style="--pivot:211px 142px">
     <path fill="#563833" stroke-width="2.5" d="M168 129L205 136Q203 141 205 146L167 139Z"/>
     <circle cx="152" cy="131" r="20" fill="none" stroke="#182635" stroke-width="8"/>
     <circle cx="152" cy="131" r="20" fill="none" stroke="#9bc5d4" stroke-width="3"/>
     <path d="M139 128Q141 120 150 118" fill="none" stroke="white" stroke-width="3.3"/>
     <g class="signals hidden" fill="#ffd543" stroke="#8f531d" stroke-width="1.2">
      <path d="M168 103L171 111L180 114L171 117L168 126L165 117L157 114L165 111Z"/>
     </g>
    </g>
   </g>
    <g clip-path="url(#right-join)">
     <g class="hello hidden" style="--pivot:175px 132px">
      <path data-fur="" d="M164 118Q206 132 215 98Q210 94 208 87C206 81 211 80 216 86L215 73C215 66 221 66 222 72L224 81L227 68C228 62 235 63 234 70L232 83L239 75C244 70 248 75 244 81L233 98Q231 102 227 104C221 137 194 150 165 143Z"/>
      <path fill="none" class="detail" d="M216 86Q222 85 223 91"/>
     </g>
    </g>
    <g clip-path="url(#left-join)">
     <g class="hail hidden" style="--pivot:122px 132px">
      <path data-fur="" d="M133 118Q91 132 82 98Q87 94 89 87C91 81 86 80 81 86L82 73C82 66 76 66 75 72L73 81L70 68C69 62 62 63 63 70L65 83L58 75C53 70 49 75 53 81L64 98Q66 102 70 104C76 137 103 150 132 143Z"/>
      <path fill="none" class="detail" d="M81 86Q75 85 74 91"/>
     </g>
    </g>
    <g clip-path="url(#right-join)">
     <g class="fist hidden" style="--pivot:175px 132px">
      <path data-fur="" d="M166 119C196 128 211 118 212 97L206 87Q204 80 209 80Q208 73 215 73Q219 68 224 72C232 70 235 76 234 82L231 92Q229 97 224 99C224 132 201 149 166 143Z"/>
      <path fill="none" class="detail" d="M209 80L219 81C226 82 223 89 215 88M215 73L215 80M224 72L223 80"/>
     </g>
    </g>
    <g clip-path="url(#right-join)">
     <g class="salute hidden" style="--pivot:175px 132px">
      <path data-fur="" d="M166 117Q215 139 211 112L202 76L190 60C186 55 189 52 195 55L201 58L193 47C189 40 195 38 200 43L210 51Q221 51 215 72L226 110C235 149 196 148 165 144Z"/>
      <path fill="none" class="detail" d="M201 58L205 61M210 51L206 48"/>
     </g>
    </g>
    <g clip-path="url(#chin-join)">
     <g class="chin hidden" style="--pivot:175px 132px">
      <path data-fur="" d="M163 124L193 134L189 122Q183 121 182 116Q177 118 176 112Q172 109 177 105L168 105C160 105 161 99 168 99Q177 97 184 101C184 94 191 93 191 101L195 115C204 129 214 154 201 155Q189 156 164 138Z"/>
      <path fill="none" class="detail" d="M177 105Q181 102 185 104M176 112Q177 108 183 108M182 116Q180 113 186 112"/>
     </g>
    </g>
   <g class="watch hidden" style="--pivot:122px 132px">
    <path data-fur="" d="M117 119C107 131 104 149 114 157Q125 168 164 151L180 141Q187 138 183 132Q183 123 174 125L152 134L132 139L130 120Z" pathLength="100" stroke-dasharray="85 100"/>
    <path fill="#303845" d="M133 133L151 129L160 155L141 160Z"/>
    <circle fill="#263844" cx="146" cy="146" r="14"/>
    <circle fill="#6cffd1" cx="146" cy="146" r="10"/>
    <path d="M146 139V146L152 149" fill="none" stroke-width="3"/>
   </g>
  </g>
  </g>
   </g>
  </g>
   <g class="pet-body hidden" style="--pivot:93px 209px">
    <g transform="translate(-26 -34)">
  <g class="pet-tail" style="--pivot:120px 181px">
   <g class="wag">
    <path fill="var(--tail)" d="M123 201Q92 178 49 147C37 138 41 131 53 126Q69 119 82 120C92 120 101 136 129 163Z"/>
    <path fill="#e37c40" stroke="none" d="M43.7 135Q52 140 117 188L116 193Q91 176 49 145Q43 140 43.7 135"/>
    <path class="detail" fill="none" stroke="var(--grid)" d="M44 134Q62 128 98 137M57 150Q85 145 111 154M78 165Q96 163 114 166M86 122Q68 137 64 156M99 137Q85 152 81 168M110 153Q99 165 97 180"/>
   </g>
  </g>
    </g>
    <g class="far-hind paw" style="--pivot:120px 157px">
     <g class="web" style="--pivot:120px 205px">
      <path class="sole" fill="var(--gold)" stroke="#8d4028" transform="translate(120 205)" d="M-6 -6Q4 -7 11 -2L25 1Q21 4 26 7Q25 10 20 10H-4Q-9 10 -7 4Z"/>
      <path transform="translate(120 205)" class="detail" fill="none" d="M14 4L19 5M12 7L16 10"/>
     </g>
     <path data-fur="" class="limb" d="M110 149Q108 167 113 206Q120 209 127 205L130 150"/>
    </g>
    <g class="far-fore paw" style="--pivot:193px 162px">
     <g class="web" style="--pivot:193px 205px">
      <path data-fur="" class="sole" transform="translate(193 205)" d="M-6 -6Q4 -7 11 -2L25 1Q21 4 26 7Q25 10 20 10H-4Q-9 10 -7 4Z"/>
      <path transform="translate(193 205)" class="detail" fill="none" d="M14 4L19 5M12 7L16 10"/>
     </g>
     <path data-fur="" class="limb" d="M183 154Q181 172 186 206Q193 209 200 205L203 155"/>
    </g>
    <path data-fur="" class="pet-torso" d="M212 113Q161 105 91 126C74 131 79 156 84 173Q126 183 164 185Q210 187 224 172Q232 117 212 113Z"/>
    <g class="hind paw" style="--pivot:92px 161px">
     <g class="web" style="--pivot:92px 211px">
      <path class="sole" fill="var(--gold)" stroke="#8d4028" transform="translate(92 211)" d="M-6 -6Q4 -7 11 -2L25 1Q21 4 26 7Q25 10 20 10H-4Q-9 10 -7 4Z"/>
      <path transform="translate(92 211)" class="detail" fill="none" d="M14 4L19 5M12 7L16 10"/>
     </g>
     <path data-fur="" class="limb" d="M82 153Q80 171 85 212Q92 215 99 211L102 154"/>
    </g>
    <g class="fore paw" style="--pivot:158px 170px">
     <g class="web" style="--pivot:158px 211px">
      <path data-fur="" class="sole" transform="translate(158 211)" d="M-6 -6Q4 -7 11 -2L25 1Q21 4 26 7Q25 10 20 10H-4Q-9 10 -7 4Z"/>
      <path transform="translate(158 211)" class="detail" fill="none" d="M14 4L19 5M12 7L16 10"/>
     </g>
     <path data-fur="" class="limb" d="M148 162Q146 180 151 212Q158 215 165 211L168 163"/>
    </g>
    <g fill="#bc3440" style="display:var(--perry-scarf,none)">
     <path d="M140 114Q132 151 142 185L155 185Q145 150 154 112Z"/>
     <path d="M145 162L130 188L117 182L139 155Z"/>
     <path fill="none" stroke="#ffcf88" stroke-width="3" d="M123 177L133 182"/>
     <path fill="#d84949" d="M137 153Q151 150 151 160L147 169Q133 169 134 160Z"/>
    </g>
    <use class="walking" href="#new-year-star" x="143" y="141" style="display:var(--perry-star,none)"/>
    <g class="pet-nod" style="--pivot:189px 153px">
     <g class="night-hat" transform="translate(46 62) scale(.97)">
      <path fill="#542d20" d="M119 66C90 71 74 62 85 55C95 48 129 49 154 49L184 52L176 61Z"/>
      <use href="#fedora"/>
     </g>
     <path class="walking" d="M195 112Q188 100 194 93M196 112Q199 99 212 95M198 112Q206 105 217 106" fill="none"/>
     <g clip-path="url(#pet-face)">
      <g class="snoozing hidden" fill="none" stroke-width="2.8">
       <path d="M163 138Q174 148 185 138M198 136Q207 146 217 136"/>
      </g>
      <g class="blank">
      <ellipse class="white" cx="175" cy="138" rx="13" ry="11"/>
      <ellipse class="white" cx="208" cy="136" rx="11.5" ry="10.5"/>
      <g class="dart-l"><circle class="pupil" cx="171" cy="138" r="5"/><circle class="shine" cx="169" cy="136" r="1.6"/></g>
      <g class="dart-r"><circle class="pupil" cx="211" cy="136" r="4.8"/><circle class="shine" cx="209" cy="134" r="1.5"/></g>
      </g>
     </g>
     <g transform="translate(33 68)">
     <g class="pet-bill" style="--pivot:155px 99px" stroke="var(--rim)">
      <path class="lower-bill" style="--pivot:146px 97px" fill="var(--gold)" d="M141 96C133 105 149 111 167 106Q178 103 184 97L166 91Z"/>
      <path fill="var(--gold)" d="M140 103C133 94 151 92 156 86C160 81 162 74 166 75Q169 75 171 87C193 83 210 88 211 94Q211 101 185 98L176 97Q157 95 146 101" />
      <path class="detail" d="M166 90Q168 88 174 87" fill="none"/>
      <path class="smile hidden" stroke-width="3" stroke="var(--gold)" fill="var(--gold)" d="M144 98Q162 91 179 97L170 102L147 104Z"/>
      <path class="smile hidden" fill="none" d="M145 98Q147 95 150 96M148 96Q155 105 179 97"/>
     </g>
     </g>
    </g>
   </g>
  </g>
 </g>
 </g>
</g>
<g class="alert hidden" style="--pivot:64px 71px">
 <path fill="#ffca35" stroke-width="3" d="M58 50L47 15Q46 9 53 8L68 6Q75 6 74 14L70 48Q69 53 58 50Z"/>
 <circle cx="66" cy="65" r="8" fill="#ffca35" stroke-width="3"/>
 <path fill="none" d="M36 44L24 36M38 60L21 62" stroke="#ec9822" stroke-width="5"/>
</g>
<g class="chatter hidden" style="--pivot:161px 89px">
 <path d="M105 79L85 42L115 47L127 20L153 38L177 14L185 33L222 14L214 42L240 48L215 65L223 82L192 76L182 98L162 79L133 94L132 77Z" fill="#ffe483" stroke-width="2.6"/>
 <text x="162" y="68" text-anchor="middle" font-family="Helvetica Neue,Arial,sans-serif" font-size="42" font-style="italic" font-weight="900" letter-spacing="1" fill="#302027" stroke-width="1">krrr</text>
</g>
<g transform="translate(93 6)">
<g class="sleep hidden" fill="none" stroke="var(--perry-z,#4287a3)" stroke-width="5">
 <g class="z1" style="--pivot:76px 106px"><path d="M69 99H83L69 113H83"/></g>
 <g class="z2" style="--pivot:51px 78px"><path d="M42 69H60L42 87H60"/></g>
 <g class="z3" style="--pivot:72px 44px"><path d="M60 32H84L60 56H84"/></g>
</g>
</g>
</g>
</svg>


`

const poses = `
:host{display:block}
svg{display:block;width:100%;height:auto}
[data-wide] .upper{transform:translateY(-12px)}
[data-wide] .arch{opacity:1}
[data-wide] .brow{opacity:0}
[data-wide] .pupil{transform:translateY(2px)}
[data-state]:not([data-state="idle"]) .folded{opacity:0}
[data-state="working"] :is(.file,.detective,.glass){opacity:1}
[data-state="working"] .pupil{transform:translate(-2px,5px)}
[data-state="working"] :is(.brow,.upper){transform:translateY(2px)}
[data-state="working"] .lower{transform:translateY(-2px)}
[data-state="working"] .head{transform:rotate(3deg)}
[data-state="needs-you"] :is(.hello,.hail,.alert){opacity:1}
[data-state="needs-you"] .alert{transform:translate(-10px,-2px) scale(.9)}
[data-state="tip"] :is(.salute,.relaxed){opacity:1}
[data-state="done"] :is(.smile,.fist,.relaxed,.left-eye .closed){opacity:1}
[data-state="done"] .left-eye .aperture{transform:scaleY(.05);opacity:0}
[data-state="done"] .left-eye .closed{transform:scaleY(-1)}
[data-state="failed"] :is(.relaxed,.loose,.sweat){opacity:1}
[data-state="failed"] .head{transform:rotate(3deg)}
[data-state="failed"] .tail{transform:rotate(-29deg)}
[data-state="failed"] .lean{transform:rotate(3deg) scale(1.045,.935)}
[data-state="failed"] .brim{transform:rotate(3deg)}
[data-state="failed"] .left-eye :is(.brow,.upper){transform:translateY(2px) rotate(-16deg)}
[data-state="failed"] .right-eye :is(.brow,.upper){transform:translateY(2px) rotate(16deg)}
[data-state="failed"] .pupil{transform:translate(-1px,6px)}
[data-state="failed"] .bill{transform:rotate(4deg)}
[data-state="waving"] :is(.hello,.relaxed,.smile){opacity:1}
[data-state="waving"] .head{transform:rotate(-2deg)}
[data-state="dragged"] :is(.open,.kicks){opacity:1}
[data-state="dragged"] :is(.left-foot,.right-foot,.hips){opacity:0}
[data-state="dragged"] .acting{transform:translateY(-5px) scale(.96)}
[data-state="dragged"] .tail{transform:rotate(-43deg)}
[data-pet] .agent{opacity:0}
[data-pet] .pet-body,[data-state="pet-perry"] .chatter{opacity:1}
.pet-tail{transform:rotate(-80deg)}
[data-state="asleep"] :is(.sleep,.snoozing){opacity:1}
[data-state="asleep"] .blank{opacity:0}
[data-state="asleep"] .walking,[data-state]:not([data-state="asleep"]) .night-hat{visibility:hidden}
[data-state="asleep"] .pet-body{transform:translateY(30px)}
[data-state="asleep"] .pet-nod{transform:rotate(7deg)}
[data-state="asleep"] .pet-tail{transform:rotate(-58deg)}
[data-state="asleep"] .hind{transform:scaleY(.4)}
[data-state="asleep"] .hind .web{transform:scaleY(2.5)}
[data-state="asleep"] .fore{transform:scaleY(.268293)}
[data-state="asleep"] .fore .web{transform:scaleY(3.72727)}
[data-state="asleep"] .far-hind{transform:scaleY(.46875)}
[data-state="asleep"] .far-hind .web{transform:scaleY(2.133333)}
[data-state="asleep"] .far-fore{transform:scaleY(.406977)}
[data-state="asleep"] .far-fore .web{transform:scaleY(2.45714)}
`

const states = ['idle','working','needs-you','done','tip','failed','asleep','waving','dragged','pet-perry']
const sway = 'cubic-bezier(.45,0,.55,1)'

function draw(host) {
  const frame = document.createElement('span')
  frame.style.display = 'block'
  const root = frame.attachShadow({mode:'open'})
  root.innerHTML = '<style>' + poses + '</style>' + artwork
  host.append(frame)
  return root.querySelector('svg')
}

const onAllFours = state => state==='pet-perry' || state==='asleep'
function pose(svg, state) {
  svg.toggleAttribute('data-pet', onAllFours(state))
  svg.dataset.state = state
  svg.toggleAttribute('data-wide', ['needs-you','done','dragged'].includes(state))
}

// Coordinates in the artwork's local frame. Keep transforms in the same
// order so the browser interpolates each component through the intended arc.
const p = (x=0,y=0,r=0,w=1,h=w) => (`translate(${x}px,${y}px) rotate(${r}deg) scale(${w},${h})`)
const turn = degrees => p(0,0,degrees)
const rest = p()
const bend = (w,h,r=0) => p(0,0,r,w,h)
const idleActions = ['scan','tip','tap','brim','double-take','watch']

export function mount(el) {
  const rig = draw(el)
  rig.classList.add('rig')
  const frame = rig.getRootNode().host
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const events = new AbortController()
  const candidates = rig.querySelectorAll('g,path,circle,ellipse')
  const agentIndex = Array.from(candidates).indexOf(rig.querySelector('.agent'))
  const animations = new Set()
  const reduced = () => media.matches || el.hasAttribute('data-reduced-motion')
  let state = 'idle', lastAction, disposed = false
  // Resting: the endless loops (and the idle fidget timer) are not running. Event cues (enter/cue) still play out once.
  let resting = false, cueTimer
  let impulse, counter, lastMove, velocity = 0, limit = 13
  const pendulum = rig.querySelector('.pendulum')
  const swayTail = rig.querySelector('.sway')

  // Timed cues use the same pausable document timeline as the drawing.
  // Keep handles even after DOM removal, when getAnimations() loses them.
  function play(target, frames, timing, finish) {
    const a = target.animate(frames,timing)
    animations.add(a)
    a.onfinish = () => {
      if (animations.delete(a)) finish?.()
    }
    if (document.hidden) a.pause()
    return a
  }
  function cancel(a) {
    if (animations.delete(a)) {
      a.onfinish = null
      a.cancel()
    }
  }
  function stop() {
    for (const a of animations) cancel(a)
    impulse = counter = lastMove = undefined
    velocity = 0
  }
  function after(duration, fn) {
    return play(rig,[],{duration},fn)
  }
  function animate(selector, duration, values, options={}) {
    const {delay=0, loop=false, hold=false, easing=sway, offsets} = options
    // A replacement drawing uses a held exposure. Only floating effects fade.
    const swap = typeof values[0]==='number' && !selector.match(/alert|chatter|signals|sleep|sweat|\.z[123]/)
    const frames = values.map((value,i) => ({
      ...(typeof value === 'string' ? {transform:value} :
          typeof value === 'number' ? {opacity:value} : value),
      easing:swap?'steps(2,jump-none)':easing, offset:offsets?.[i] ?? null
    }))
    for (const part of rig.querySelectorAll(selector)) {
      play(part,frames,{duration,delay,iterations:loop?Infinity:1,fill:hold?'backwards':'none'})
    }
  }
  function idleCue(wait = 12000 + Math.random()*8000) {
    if (resting) return
    cueTimer = after(wait, () => {
      if (resting) return
      const choices = idleActions.filter(a => a !== lastAction)
      lastAction = choices[Math.floor(Math.random()*choices.length)]
      act(lastAction)
      idleCue()
    })
  }

  function act(action) {
    if (action==='tap') {
      animate('.right-foot',730,[0,-18,0,-20,0,-13,0].map(turn))
      animate('.lean',840,[rest,turn(-2),turn(-2),rest])
      animate('.nod',820,[rest,turn(4),turn(4),rest])
      animate('.pupil',740,[rest,p(3,4),p(3,4),rest])
    } else if (action==='scan'||action==='double-take') {
      const quick = action==='double-take'
      const time = quick ? 890 : 1260
      const beats = {offsets:[0,.1,.22,.4,.51,.77,.88,1]}
      animate('.lean',time,[0,1,-3,-3,3,3,-1,0].map(turn),beats)
      animate('.nod',time,[0,2,-3,-2,3,2,-1,0].map(turn),beats)
      animate('.pupil',time-65,[rest,p(-5,2),p(-5,2),p(-5,2),p(5,2),p(5,2),rest,rest],beats)
      animate('.bill',time,[0,1,3,2,-3,-2,1,0].map(turn),beats)
      animate('.hat-lag',time,[0,-1,2,0,-2,1,1,0].map(turn),{...beats,delay:40})
      if (quick) animate('.left-eye',550,[rest,bend(1,1.18),rest],{delay:245})
    } else {
      const watch = action==='watch'
      const time = watch ? 1200 : 880
      const beats = {offsets:[0,.13,.27,.68,.87,1]}
      animate('.folded',time,[1,0,0,0,0,1],beats)
      animate(watch?'.watch,.loose':'.salute,.relaxed',time,[0,1,1,1,1,0],beats)
      animate('.lean',time,[rest,bend(1.02,.97),turn(-1),turn(1),bend(1.01,.99),rest],beats)
      if (watch) {
        animate('.watch',time,[turn(27),turn(14),turn(-9),turn(-5),turn(16),turn(27)],beats)
        animate('.nod',time,[0,-2,5,4,-1,0].map(turn),beats)
        animate('.pupil',time,[rest,rest,p(-5,5),p(-5,5),rest,rest],beats)
      } else {
        animate('.salute',time,[turn(42),turn(24),rest,turn(-3),turn(24),turn(42)],beats)
        animate('.hat-lag',520,action==='tip' ?
          [rest,turn(2),turn(2),turn(-1),rest] :
          [rest,turn(-2),turn(2),turn(-1),rest],{delay:180})
        animate('.nod',time,[0,-1,1,3,-1,0].map(turn),beats)
      }
    }
  }

  function motion(delay,drop,replay) {
    const enter = (s,d,v,offsets) => animate(s,d,v,{delay,hold:true,offsets})
    const loop = (s,d,v,start=0,offsets) => { if (!resting) animate(s,d,v,{delay:delay+start,loop:true,offsets}) }
    const cue = (s,d,v,start=0,offsets) => animate(s,d,v,{delay:delay+start,offsets})
    if (state==='idle') {
      loop('.breath',3930,[rest,bend(1.015,.974),rest])
      loop('.sway',4350,[0,-10,4,0].map(turn),230,[0,.39,.82,1])
      if (drop) {
        enter('.landing',530,[p(0,-6),bend(1.07,.914,-1),bend(.98,1.027,2),turn(-1),rest],[0,.25,.54,.76,1])
        enter('.hat-lag',910,[rest,turn(2),turn(-2),turn(2),turn(2),turn(-1),rest])
        cue('.salute',660,[34,17,0,-4,19,34].map(turn),300)
        cue('.salute,.relaxed',660,[0,1,1,1,1,0],300)
        cue('.folded',660,[1,0,0,0,0,1],300)
        cue('.bill',420,[0,5,-3,0].map(turn),80)
      }
      idleCue(replay?delay+190:undefined)
    }
    if (state==='working') {
      // The hand turns at the shoulder. Counter-rotate the glass about the
      // grip so the lens traces the page, then lines up with the right eye.
      // Pause with a finger under the bill, then open the file on one exposure.
      const inspect=1240
      enter('.chin,.relaxed',1000,[1,1,0,0],[0,.83,.95,1])
      enter('.file,.detective,.glass',1000,[0,0,1,1],[0,.83,.95,1])
      enter('.chin',1000,[turn(12),turn(-2),rest,rest,turn(12)],[0,.23,.4,.78,1])
      enter('.pupil',inspect,[p(1,-2),p(3,-2),p(3,-2),p(-2,5)],[0,.23,.64,1])
      cue('.file',350,[bend(.94,.94,11),turn(-3),rest],890)
      cue('.detective,.glass',350,[turn(28),turn(5),turn(14)],890)
      cue('.lens',350,[turn(-22),turn(-8),turn(-27)],890)
      const t=3940, beats=[0,.15,.28,.37,.48,.57,.73,.84,.94,1]
      loop('.detective,.glass',t,[14,32,3,10,-24,-69,-69,-35,17,14].map(turn),inspect,beats)
      loop('.lens',t,[turn(-27),turn(-39),turn(-24),turn(-26),turn(33),p(0,0,101,.76),p(0,0,101,.76),turn(48),turn(-23),turn(-27)],inspect,beats)
      loop('.print',t,[bend(1.13,1.13),rest,bend(1.09,1.09),bend(1.12,1.12),rest,rest,rest,rest,bend(1.1,1.1),bend(1.13,1.13)],inspect,beats)
      loop('.right-eye',t,[rest,rest,rest,rest,rest,p(-2,0,0,1.14),p(-2,0,0,1.14),rest,rest,rest],inspect,beats)
      loop('.file',t,[rest,turn(-4),turn(3),rest,turn(6),turn(10),turn(10),turn(3),turn(-2),rest],inspect,beats)
      loop('.evidence',t,[rest,p(0,-6),rest,rest,rest,rest,p(1,-4),rest,p(0,-3),rest],inspect,beats)
      loop('.pupil',t,[p(-2,5),p(-5,5),p(2,5),p(2,5),rest,p(1,1),p(1,1),p(-1,4),p(-2,5),p(-2,5)],inspect,beats)
      loop('.nod',t,[0,-3,2,1,-4,-3,-3,1,2,0].map(turn),inspect,beats)
      loop('.breath',t,[rest,bend(1.01,.98),rest,bend(1.025,.96),rest,bend(.99,1.013),rest,bend(1.01,.98),rest,rest],inspect,beats)
      loop('.signals',t,[0,0,0,0,0,1,0,0,0,0],inspect+70,beats)
      loop('.sway',t,[0,-12,6,-8,0].map(turn))
    }
    if (state==='needs-you') {
      const beats=[0,.21,.31,.47,.63,.72,.88,1]
      enter('.landing',1060,[rest,bend(1.055,.91,-1),p(0,-5,0,.97,1.045),p(1,-20,1),p(1,-8,0,.98,1.02),bend(1.055,.924),bend(.99,1.014),rest],beats)
      enter('.nod',1060,[0,3,1,-3,-2,3,-1,0].map(turn),beats)
      enter('.sway',1140,[0,-12,-17,6,9,-14,4,0].map(turn),beats)
      cue('.hat-lag',1060,[rest,turn(1),turn(-2),turn(-2),turn(-1),turn(2),turn(-1),rest],46,beats)
      cue('.bill',1060,[0,3,5,-4,-2,6,-2,0].map(turn),65,beats)
      enter('.left-foot',810,[0,0,-14,-16,0].map(turn))
      enter('.right-foot',810,[0,0,13,15,0].map(turn))
      enter('.hello,.hail',1060,[0,0,1,1],[0,.54,.74,1])
      enter('.folded',1060,[1,1,0,0],[0,.54,.74,1])
      enter('.hello',1190,[turn(33),turn(33),turn(-2),turn(10),rest],[0,.52,.72,.86,1])
      enter('.hail',1190,[turn(-33),turn(-33),turn(2),turn(-10),rest],[0,.52,.72,.86,1])
      enter('.alert',1250,[p(-10,14,-11,.2),p(-10,14,-11,.2),p(-10,-5,-5,1.04),p(-10,-2,0,.9)],[0,.57,.76,1])
      enter('.alert',950,[0,0,1],[0,.72,1])
      const repeat=[0,.055,.106,.155,.21,.27,.34,1]
      loop('.lean',4850,[rest,bend(1.02,.97),turn(-2),turn(1),rest,rest,rest,rest],4910,repeat)
      loop('.hello',4850,[0,15,-3,16,-3,12,0,0].map(turn),4880,repeat)
      loop('.sway',3900,[rest,turn(-10),rest],1190)
    }
    if (state==='tip') {
      // Hold the original salute at the brim. The head, band and back brim turn together.
      const beats=[0,.18,.38,.68,.88,1]
      enter('.salute',920,[36,20,0,1,1,0].map(turn),beats)
      enter('.nod',920,[0,-1,2,4,1,0].map(turn),beats)
      enter('.lean',920,[rest,bend(1.01,.98),turn(-1),turn(1),turn(0),rest],beats)
      cue('.fedora,.back-brim',520,[0,3,3,-1,0].map(turn),230)
    }
    if (state==='done') {
      enter('.lean',730,[rest,bend(1.025,.962,-2),bend(.99,1.018,1),rest])
      enter('.fist',1050,[turn(29),turn(37),turn(2),turn(9),turn(5),turn(24),rest],[0,.14,.35,.45,.6,.83,1])
      enter('.sway',1050,[0,-10,5,-3,0].map(turn))
      cue('.nod',570,[rest,turn(-2),turn(6),turn(-1),rest],600)
      cue('.hat-lag',530,[rest,turn(-1),turn(2),turn(-1),rest],660)
    }
    if (state==='failed') {
      const beats=[0,.22,.51,.74,1]
      enter('.lean',960,[rest,bend(.99,1.015,-1),bend(1.065,.907,4),bend(1.03,.95,2),bend(1.045,.935,3)],beats)
      enter('.head',960,[0,-2,5,2,3].map(turn),beats)
      enter('.brim',1000,[0,0,3.6,3].map(turn),[0,.36,.72,1])
      enter('.tail',990,[0,5,-36,-25,-29].map(turn))
      enter('.relaxed',760,[12,-4,4,0].map(turn))
      enter('.loose',760,[-12,4,-4,0].map(turn))
      cue('.nod',960,[0,-4,4,-4,2,0].map(turn),970)
      cue('.bill',960,[4,6,1,6,2,4].map(turn),1030)
      enter('.sweat',1800,[0,0,1,1,0,0],[0,.45,.55,.79,.93,1])
      enter('.sweat',1800,[rest,rest,p(-3,-1),p(-7,12),p(-9,28),rest],[0,.45,.55,.77,.95,1])
      loop('.sweat',5200,[0,0,1,1,0,0],1800)
      loop('.sweat',5200,[rest,rest,p(-3,-1),p(-7,12),p(-9,28),rest],1800)
      loop('.breath',3900,[rest,bend(1.01,.978),rest],1700)
      loop('.sway',4100,[rest,turn(-8),rest],1090)
    }
    if (state==='asleep') {
      // Both four-legged states use the same paws. Fold each leg from
      // its own socket, counter-scaling the web at the ankle as it tucks.
      const settle=1020, beats=[0,.25,.51,.8,1]
      const depths=[0,5,17,30.5,30]
      enter('.pet-body',settle,depths.map(y=>p(0,y)),beats)
      for (const [limb,length] of [['hind',50],['fore',41],['far-hind',48],['far-fore',43]]) {
        const fold=limb.startsWith('far-')?depths.map(y=>y*.85):depths
        enter('.'+limb,settle,fold.map(y=>bend(1,(length-y)/length)),beats)
        enter('.'+limb+' .web',settle,fold.map(y=>bend(1,length/(length-y))),beats)
      }
      enter('.pet-nod',settle,[0,-2,4,9,7].map(turn),beats)
      enter('.pet-tail',settle,[-80,-77,-69,-55,-58].map(turn),beats)
      enter('.blank',settle,[1,1,0,0],[0,.16,.44,1])
      enter('.snoozing',settle,[0,0,1,1],[0,.16,.44,1])
      enter('.sleep',settle,[0,0,1],[0,.74,1])
      loop('.pet-body',4400,[p(0,30),p(0,30,0,.987,1.074),p(0,30)],settle)
      loop('.pet-nod',4400,[7,4,7].map(turn),settle+190)
      loop('.wag',4400,[0,5,0].map(turn),settle+300)
      for (let i=0;i<3;i++) {
        const start=850+i*550
        const z='.z'+(i+1)
        enter(z,start,[0,0])
        loop(z,3900,[0,1,1,0,0],start)
        loop(z,3900,[p(6,16,8,.6),p(-4,7,-6,.89),p(3,-5,5,1),p(-4,-14,-5,1.1),p(-5,-15,0,1.1)],start)
      }
    }
    if (state==='waving') {
      enter('.lean',1820,[rest,bend(1.03,.96,2),turn(-5),turn(-2),turn(-5),turn(-2),turn(-4),turn(-2),rest])
      enter('.hello',1820,[turn(28),turn(37),turn(-2),turn(23),turn(-3),turn(23),turn(-2),turn(18),rest])
      cue('.hat-lag',1740,[0,-2,2,-2,2,-2,2,-2,0].map(turn),80)
      cue('.sway',1710,[0,-14,7,-11,5,-8,0].map(turn),95)
      cue('.bill',1560,[0,4,-3,3,-2,2,0].map(turn),145)
      after(delay+1850,()=>setState('idle'))
    }
    if (state==='dragged') {
      loop('.swing',1870,[0,3.5,-3.5,0].map(turn),0,[0,.25,.75,1])
      loop('.tail',1870,[-43,-55,-30,-43].map(turn),130,[0,.25,.75,1])
      loop('.kick-l',790,[0,17,-5,0].map(turn))
      loop('.kick-r',790,[0,5,-17,0].map(turn))
      loop('.spread-l',1150,[0,8,-5,0].map(turn))
      loop('.spread-r',1150,[0,-8,5,0].map(turn))
      loop('.hat-lag',1870,[rest,turn(-2),turn(2),rest],85,[0,.25,.75,1])
      loop('.bill',1130,[0,4,-2,0].map(turn))
    }
    if (state==='pet-perry') {
      // Shear about each root keeps the sole horizontal throughout a stride.
      const stride = (degrees,lift=1) => `skewX(${degrees}deg) scaleY(${lift})`
      loop('.pet-body',1030,[rest,bend(1,1.045),rest,bend(1,1.045),rest])
      loop('.hind,.far-fore',1030,[stride(0),stride(9),stride(0),stride(-9,.89),stride(0)])
      loop('.fore,.far-hind',1030,[stride(0),stride(-9,.89),stride(0),stride(9),stride(0)])
      loop('.pet-nod',1030,[0,2,0,-2,0].map(turn),95)
      loop('.wag',1030,[0,10,-7,0].map(turn),125)
      const darts=[0,.32,.36,.58,.62,.93,1]
      loop('.dart-l',3410,[0,0,6,6,-1,-1,0].map(x=>p(x)),0,darts)
      loop('.dart-r',3410,[0,0,-5,-5,1,1,0].map(x=>p(x)),0,darts)
      enter('.chatter',100,[0,0])
      loop('.chatter',3480,[0,1,1,1,1,0,0,0,0,0,0,0,0],100)
      loop('.chatter',3480,[p(0,8,5,.55),turn(-3),turn(3),turn(-3),turn(2),p(0,-4,-3,.75),rest,rest,rest,rest,rest,rest,p(0,8,5,.55)],100)
      loop('.pet-bill .lower-bill',3480,Array.from({length:37},(_,i)=>turn(i<14&&i%2?13:0)))
    }
  }

  function snapshot() {
    return Array.from(candidates,part=>{
      const {transform,opacity}=getComputedStyle(part)
      return {transform,opacity}
    })
  }
  function render(blend=false,drop=false) {
    if(disposed)return
    const pet=onAllFours(state)
    const duration=!blend||reduced()?0:drop?160:210
    const before=duration && snapshot()
    const replay=blend && state==='idle' && rig.dataset.state==='idle'
    stop()
    pose(rig,state)
    if(reduced())return
    const exchange=duration && (before[agentIndex].opacity==='0')!==pet
    const time=exchange?510:duration
    motion(time,drop,replay)
    if(!time)return
    const next=snapshot()
    // Sample both endpoints before installing any effects. Turn the solid
    // drawing through the exchange, replacing it at peak angular velocity.
    candidates.forEach((part,i)=>{
      const from=before[i],to=next[i]
      if(from.opacity!==to.opacity){
        const effect=part.closest('.sleep,.alert,.chatter,.sweat,.signals')
        play(part,[{opacity:from.opacity},{opacity:to.opacity}],{duration:time,easing:effect?sway:'steps(2,jump-none)'})
      }
      let frames=[from.transform,to.transform]
      if(exchange && part.matches('.agent,.pet-body')) {
        frames.splice(1,0,part.matches('.agent')?p(-51,-7,32,.955):p(12,4,-17))

      } else if(from.transform===to.transform) return
      play(part,{transform:frames},{duration:time,easing:sway})
    })
  }

  function setState(name) {
    if (disposed) return
    const key = String(name).replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase().replace(/[ _]+/g,'-')
    const next = ({pet:'pet-perry',alert:'needs-you',sleepy:'asleep',wave:'waving'})[key] || key
    if (!states.includes(next)) throw new RangeError('Unknown Perry state ' + name)
    const drop = state==='dragged' && next==='idle'
    state = next
    render(true,drop)
  }

  // Optional normalized grab point. Plain dragStart() hangs from the hat.
  function dragStart(x=173/312,y=59/312) {
    if (disposed) return
    // At a side grab, the far foot travels a longer arc.
    limit = Math.max(2,13 - Math.abs(x-173/312)*22 - Math.max(0,.18-y)*23)
    for (const part of [pendulum,rig.querySelector('.swing')]) {
      part.style.setProperty('--pivot',(x*312-27)+'px '+(y*312-34)+'px')
    }
    setState('dragged')
  }
  function dragMove(dx,dy=0) {
    if (disposed || state!=='dragged' || document.hidden || reduced()) return
    const now = performance.now()
    const dt = Math.max(8,Math.min(50,now-(lastMove??now-16)))
    lastMove = now
    velocity = velocity*.42 + .58*dx*16/dt
    const angle = Math.max(-limit,Math.min(limit,velocity*1.12))
    const stretch = Math.max(.98,Math.min(1.02,1-dy*.003))
    const start = getComputedStyle(pendulum).transform
    const tail = getComputedStyle(swayTail).transform
    cancel(impulse)
    cancel(counter)
    const timing = {duration:960}
    function recoil(part,from,peak,angle) {
      return play(part,[from,peak,turn(-angle*.42),turn(angle*.16),rest].map((transform,i)=>({
        transform, offset:[0,.092,.4,.71,1][i], easing:i===0?'ease-out':sway
      })),timing)
    }
    impulse = recoil(pendulum,start,bend(1,stretch,angle),angle)
    counter = recoil(swayTail,tail,turn(-angle*.82),-angle*.82)
  }
  // Still pose: cancel every endless loop and the fidget timer. Whatever the state's own drawing is (data-state) stays on
  // screen; cues that are already playing finish. Safe to call twice.
  function pauseLoops() {
    if (disposed || resting) return
    resting = true
    cancel(cueTimer)
    cueTimer = undefined
    for (const a of animations) {
      if (a.effect?.getComputedTiming().iterations === Infinity) cancel(a)
    }
  }
  // Back to moving: the state's loops start again from its rest pose. A no-op unless resting.
  function wake() {
    if (disposed || !resting) return
    resting = false
    if (state !== 'dragged') render()
    else motion(0,false,false)
  }
  function destroy() {
    if (disposed) return
    disposed = true
    events.abort()
    observer.disconnect()
    stop()
    frame.remove()
  }
  const observer = new MutationObserver(records => {
    if (!frame.isConnected || frame.parentNode !== el) destroy()
    else if (records.some(record => record.type==='attributes')) render()
  })
  observer.observe(el,{childList:true,attributes:true,attributeFilter:['data-reduced-motion']})
  for (let root=el.getRootNode();root instanceof ShadowRoot;root=root.host.getRootNode()) {
    observer.observe(root,{childList:true,subtree:true})
  }
  observer.observe(document,{childList:true,subtree:true})
  media.addEventListener('change',()=>render(),{signal:events.signal})
  document.addEventListener('visibilitychange',()=>{
    for (const a of animations) {
      if (document.hidden && a.playState==='running') a.pause()
      else if (!document.hidden && a.playState==='paused') a.play()
    }
  },{signal:events.signal})
  render()
  return {setState,wave:()=>setState('waving'),dragStart,dragMove,dragEnd:()=>setState('idle'),rest:pauseLoops,wake,destroy}
}
