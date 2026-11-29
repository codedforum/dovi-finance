// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "openzeppelin-contracts/contracts/access/Ownable.sol";
import {DoviClaim} from "../src/DoviClaim.sol";
import {DoviClaimV5} from "../src/DoviClaimV5.sol";

contract DoviClaimMainnetAttackTest is Test {
    address constant LIVE = 0xaEb374476A6aD16F11d357C79C41Fc8f70788a5D;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant ATTACKER = address(0xBAD);

    DoviClaimV5 live;

    uint256 attesterPk = 0xA11CE;
    address attester;
    address owner = makeAddr("owner");
    address feeTo = makeAddr("feeTo");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org")));
        live = DoviClaimV5(LIVE);
        attester = vm.addr(attesterPk);
    }

    function _sig(DoviClaimV5 c, bytes32 id, address recipient, uint64 deadline, uint256 pk) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(abi.encode(c.ATTEST_TYPEHASH(), id, recipient, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", c.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_live_immutables_match_the_audit() public view {
        assertEq(address(live.token()), USDC);
        assertEq(live.minAmount(), 1_000_000);
        assertEq(live.MAX_FEE_BPS(), 150);
        assertEq(live.MAX_EXPIRY(), 30 days);
        assertEq(live.feeBps(), 100);
        assertEq(live.perClaimCap(), 10_000_000);
        assertEq(live.perSenderDayCap(), 50_000_000);
        assertEq(live.globalCap(), 500_000_000);
        assertEq(live.totalLocked(), 0);
        assertFalse(live.paused());
    }

    function test_live_owner_surface_rejects_strangers() public {
        vm.startPrank(ATTACKER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.setPaused(true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.setAttester(ATTACKER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.setFeeRecipient(ATTACKER);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.setFee(150, 1_000_000);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.setCaps(type(uint96).max, type(uint96).max, type(uint96).max);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, ATTACKER));
        live.transferOwnership(ATTACKER);
        vm.stopPrank();
    }

    function test_live_claim_of_unknown_id_reverts() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory sig = _sig(live, keccak256("no such claim"), ATTACKER, dl, 0xBEEF);
        vm.expectRevert(DoviClaim.NotOpen.selector);
        live.claim(keccak256("no such claim"), ATTACKER, dl, sig);
    }

    function test_live_reclaim_of_unknown_id_reverts() public {
        vm.prank(ATTACKER);
        vm.expectRevert(DoviClaim.NotOpen.selector);
        live.reclaim(keccak256("no such claim"));
    }

    function test_live_lock_path_exists_and_gates_reclaim() public {
        deal(USDC, alice, 1_000e6);
        vm.prank(alice);
        IERC20(USDC).approve(LIVE, type(uint256).max);
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 7 days;
        uint64 lockUntil = t0 + 2 days;
        bytes32 id = keccak256("live lock");
        vm.prank(alice);
        live.createClaimLocked(id, keccak256("bob"), 5_000_000, expiry, lockUntil);
        assertEq(live.reclaimAfter(id), lockUntil);
        vm.warp(lockUntil);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        live.reclaim(id);
        vm.warp(lockUntil + 1);
        vm.prank(alice);
        live.reclaim(id);
    }

    function test_live_plain_claim_gates_reclaim_until_expiry() public {
        deal(USDC, alice, 1_000e6);
        vm.prank(alice);
        IERC20(USDC).approve(LIVE, type(uint256).max);
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 7 days;
        bytes32 id = keccak256("live plain");
        vm.prank(alice);
        live.createClaim(id, keccak256("bob"), 5_000_000, expiry);
        assertEq(live.reclaimAfter(id), expiry);
        vm.warp(t0 + 1 days);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        live.reclaim(id);
        vm.warp(expiry + 1);
        vm.prank(alice);
        live.reclaim(id);
    }

    function _fresh() internal returns (DoviClaimV5 c) {
        c = new DoviClaimV5(owner, IERC20(USDC), attester, feeTo, 100, 100_000, 1_000_000, 10_000_000, 50_000_000, 500_000_000);
        deal(USDC, alice, 1_000e6);
        deal(USDC, bob, 1_000e6);
        vm.prank(alice);
        IERC20(USDC).approve(address(c), type(uint256).max);
    }

    function test_sender_cannot_reclaim_before_expiry() public {
        DoviClaimV5 c = _fresh();
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 7 days;
        bytes32 id = bytes32(uint256(1));
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, expiry);
        assertEq(IERC20(USDC).balanceOf(address(c)), 5_100_000);
        vm.warp(t0 + 1 hours);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        assertEq(IERC20(USDC).balanceOf(address(c)), 5_100_000);
        vm.warp(expiry + 1);
        vm.prank(alice);
        c.reclaim(id);
        assertEq(IERC20(USDC).balanceOf(address(c)), 0);
    }

    function test_reclaim_front_run_is_blocked_before_expiry() public {
        DoviClaimV5 c = _fresh();
        uint64 t0 = uint64(block.timestamp);
        bytes32 id = bytes32(uint256(2));
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, t0 + 7 days);
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory sig = _sig(c, id, bob, dl, attesterPk);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        c.claim(id, bob, dl, sig);
        assertEq(IERC20(USDC).balanceOf(bob), 1_005_000_000);
    }

    function test_per_claim_and_minimum_bounds() public {
        DoviClaimV5 c = _fresh();
        vm.startPrank(alice);
        vm.expectRevert(DoviClaim.BadAmount.selector);
        c.createClaim(bytes32(uint256(3)), keccak256("bob"), 999_999, uint64(block.timestamp + 1 days));
        vm.expectRevert(DoviClaim.BadAmount.selector);
        c.createClaim(bytes32(uint256(4)), keccak256("bob"), 10_000_001, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_per_sender_day_cap_and_global_cap() public {
        DoviClaimV5 c = _fresh();
        vm.startPrank(alice);
        c.createClaim(bytes32(uint256(5)), keccak256("bob"), 10_000_000, uint64(block.timestamp + 1 days));
        c.createClaim(bytes32(uint256(6)), keccak256("bob"), 10_000_000, uint64(block.timestamp + 1 days));
        c.createClaim(bytes32(uint256(7)), keccak256("bob"), 10_000_000, uint64(block.timestamp + 1 days));
        c.createClaim(bytes32(uint256(8)), keccak256("bob"), 10_000_000, uint64(block.timestamp + 1 days));
        c.createClaim(bytes32(uint256(9)), keccak256("bob"), 10_000_000, uint64(block.timestamp + 1 days));
        vm.expectRevert(DoviClaim.CapExceeded.selector);
        c.createClaim(bytes32(uint256(10)), keccak256("bob"), 1_000_000, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }

    function test_attester_rotation_kills_old_signatures() public {
        DoviClaimV5 c = _fresh();
        bytes32 id = bytes32(uint256(11));
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, uint64(block.timestamp + 1 days));
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory old = _sig(c, id, bob, dl, attesterPk);
        vm.prank(owner);
        c.setAttester(makeAddr("newAttester"));
        vm.expectRevert(DoviClaim.BadSignature.selector);
        c.claim(id, bob, dl, old);
    }

    function test_pause_blocks_create_and_claim_not_reclaim() public {
        DoviClaimV5 c = _fresh();
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 1 days;
        bytes32 id = bytes32(uint256(12));
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, expiry);
        uint64 dl = uint64(block.timestamp + 1 hours);
        bytes memory sig = _sig(c, id, bob, dl, attesterPk);
        vm.prank(owner);
        c.setPaused(true);
        vm.expectRevert(DoviClaimV5.PausedError.selector);
        c.claim(id, bob, dl, sig);
        vm.warp(expiry + 1);
        vm.prank(alice);
        c.reclaim(id);
        assertEq(IERC20(USDC).balanceOf(address(c)), 0);
    }

    function test_expiry_bounds_and_duplicate_id() public {
        DoviClaimV5 c = _fresh();
        vm.startPrank(alice);
        vm.expectRevert(DoviClaim.BadExpiry.selector);
        c.createClaim(bytes32(uint256(13)), keccak256("bob"), 1_000_000, uint64(block.timestamp));
        vm.expectRevert(DoviClaim.BadExpiry.selector);
        c.createClaim(bytes32(uint256(14)), keccak256("bob"), 1_000_000, uint64(block.timestamp + 30 days + 1));
        c.createClaim(bytes32(uint256(15)), keccak256("bob"), 1_000_000, uint64(block.timestamp + 1 days));
        vm.expectRevert(DoviClaim.Exists.selector);
        c.createClaim(bytes32(uint256(15)), keccak256("bob"), 1_000_000, uint64(block.timestamp + 1 days));
        vm.expectRevert(DoviClaim.BadRecipient.selector);
        c.createClaim(bytes32(uint256(16)), bytes32(0), 1_000_000, uint64(block.timestamp + 1 days));
        vm.stopPrank();
    }
}
